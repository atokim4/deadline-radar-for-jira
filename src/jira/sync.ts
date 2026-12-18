import { createHash } from "node:crypto";
import type { ItemDraft } from "../scan/items";
import type { ScanResult } from "../scan/service";
import { adfCode, adfText, describeItem, paragraphDoc } from "./adf";
import { fingerprintLabel, JiraError, RADAR_LABEL, type JiraPort, type RadarIssue, type RadarProperty } from "./port";

/** Bump when the description layout changes, so the next sync rewrites every item once. */
const CONTENT_VERSION = 1;

/**
 * What the item says, minus the commit, the scan date and the due date (which moves to today inside the buffer
 * window, and which the team may have changed by hand): a rescan of unchanged code writes nothing.
 */
export function contentHash(draft: ItemDraft): string {
  const content = [
    CONTENT_VERSION,
    draft.summary,
    draft.deadline.date,
    draft.evidence.map((e) => [e.line, e.rule, e.message, e.snippet ?? ""]),
    draft.steps.map((s) => [s.rule, s.fix]),
    draft.cli?.command ?? "",
  ];
  return createHash("sha256").update(JSON.stringify(content)).digest("hex").slice(0, 16);
}

export type SyncStep =
  | { kind: "create"; draft: ItemDraft }
  /** `returned`: the item was marked gone by an earlier scan and the finding is back. */
  | { kind: "update"; draft: ItemDraft; issue: RadarIssue; returned: boolean }
  | { kind: "unchanged"; draft: ItemDraft; issue: RadarIssue }
  /** The team closed it but the code still has it. Never reopened: only reported. */
  | { kind: "closed"; draft: ItemDraft; issue: RadarIssue }
  /** The finding is no longer in the code: one comment, then left alone. */
  | { kind: "gone"; issue: RadarIssue & { property: RadarProperty } };

export interface SyncPlan {
  steps: SyncStep[];
  /** Later items carrying the same fingerprint label as an earlier one (made by hand or a race). Left untouched. */
  duplicates: string[];
}

/**
 * Decides what to write, without writing. `existing` must come oldest first: the oldest item with a fingerprint is
 * the one kept up to date. An item is only marked gone when its checker ran and its file was read or deleted:
 * items of other repos, files the read budget left out, and anything after a partial scan are left alone, because
 * a file that wasn't read is not a fix.
 */
export function planSync(scan: Pick<ScanResult, "repo" | "items" | "partial" | "checkersRun" | "notUsed" | "readPaths" | "listedPaths">, existing: readonly RadarIssue[]): SyncPlan {
  const byFingerprint = new Map<string, RadarIssue>();
  const duplicates: string[] = [];
  for (const issue of existing) {
    const fp = issue.property?.fingerprint ?? issue.labels.find((l) => l.startsWith("dr-"))?.slice(3);
    if (!fp) continue;
    if (byFingerprint.has(fp)) duplicates.push(issue.key);
    else byFingerprint.set(fp, issue);
  }

  const steps: SyncStep[] = [];
  const current = new Set<string>();
  for (const draft of scan.items) {
    current.add(draft.fingerprint);
    const issue = byFingerprint.get(draft.fingerprint);
    if (!issue) steps.push({ kind: "create", draft });
    else if (issue.done) steps.push({ kind: "closed", draft, issue });
    else if (issue.property?.goneAt) steps.push({ kind: "update", draft, issue, returned: true });
    else if (issue.property?.hash !== contentHash(draft)) steps.push({ kind: "update", draft, issue, returned: false });
    else steps.push({ kind: "unchanged", draft, issue });
  }

  if (!scan.partial) {
    // A checker skipped because its subject (a model name, a package) is in none of the files read had nothing to find:
    // that is how a fix usually looks, so it counts as having run.
    const ran = new Set<string>([...scan.checkersRun.map((c) => c.id), ...scan.notUsed]);
    const read = new Set(scan.readPaths);
    const listed = new Set(scan.listedPaths);
    for (const issue of byFingerprint.values()) {
      const p = issue.property;
      if (!p || p.repo !== scan.repo || current.has(p.fingerprint) || p.goneAt || issue.done || !ran.has(p.checker) || (listed.has(p.file) && !read.has(p.file))) continue;
      steps.push({ kind: "gone", issue: { ...issue, property: p } });
    }
  }
  return { steps, duplicates };
}

export interface SyncSummary {
  created: string[];
  /** Ids of the created items, handed to the next search so Jira returns them even before its index catches up. */
  createdIds: string[];
  updated: string[];
  unchanged: number;
  closedStillFound: string[];
  gone: string[];
  duplicates: string[];
  failed: { summary: string; message: string }[];
  /** The project's create screen has no due date field, so items were made without one. */
  dueDateUnavailable: boolean;
}

export interface SyncTarget {
  projectId: string;
  issueTypeId: string;
}

const propertyOf = (draft: ItemDraft): RadarProperty => ({
  v: 1,
  fingerprint: draft.fingerprint,
  repo: draft.repo,
  checker: draft.checker,
  file: draft.file,
  deadlineDate: draft.deadline.date,
  hash: contentHash(draft),
});

const dueDateRejected = (err: unknown) => err instanceof JiraError && err.status === 400 && /duedate/i.test(err.message);

export interface SyncOptions {
  /** Items created moments ago (the last sync, or a run that died half way), for Jira's search to include. */
  reconcileIds?: readonly string[];
  /** Called after each create, so a caller can remember the id before the sync ends. */
  onCreated?: (id: string) => Promise<void>;
}

/** Auth and permission failures stop the whole sync: every following call would fail the same way. */
const fatal = (err: unknown) => err instanceof JiraError && (err.status === 401 || err.status === 403);

/**
 * Brings the project's Deadline Radar work items in line with one scan: creates new ones, edits changed ones,
 * comments once on the ones whose finding went away. Safe to run twice on the same scan: the second run finds
 * everything unchanged. Never deletes, closes or reopens anything. A due date the team changed by hand is kept
 * unless the vendor's date itself moves.
 */
export async function syncItems(jira: JiraPort, target: SyncTarget, scan: ScanResult, opts: SyncOptions = {}): Promise<SyncSummary> {
  const existing = await jira.findRadarIssues(target.projectId, opts.reconcileIds);
  const plan = planSync(scan, existing);
  const summary: SyncSummary = { created: [], createdIds: [], updated: [], unchanged: 0, closedStillFound: [], gone: [], duplicates: plan.duplicates, failed: [], dueDateUnavailable: false };
  const ctx = { today: scan.today, sha: scan.source.sha };
  const sha7 = scan.source.sha.slice(0, 7);

  let dueOk: boolean | undefined;
  const withDue = async () => (dueOk ??= await jira.canSetDueDate(target.projectId, target.issueTypeId));

  for (const step of plan.steps) {
    try {
      switch (step.kind) {
        case "unchanged":
          summary.unchanged++;
          break;
        case "closed":
          summary.closedStillFound.push(step.issue.key);
          break;
        case "create": {
          const due = (await withDue()) ? step.draft.due : undefined;
          const made = await jira.createIssue({
            projectId: target.projectId,
            issueTypeId: target.issueTypeId,
            summary: step.draft.summary,
            description: describeItem(step.draft, ctx),
            duedate: due,
            labels: [RADAR_LABEL, fingerprintLabel(step.draft.fingerprint)],
            property: propertyOf(step.draft),
          });
          summary.created.push(made.key);
          summary.createdIds.push(made.id);
          await opts.onCreated?.(made.id);
          break;
        }
        case "update": {
          const dateMoved = step.issue.property?.deadlineDate !== step.draft.deadline.date;
          const edit = {
            summary: step.draft.summary,
            description: describeItem(step.draft, ctx),
            duedate: dateMoved && (await withDue()) ? step.draft.due : undefined,
            addLabels: [RADAR_LABEL, fingerprintLabel(step.draft.fingerprint)].filter((l) => !step.issue.labels.includes(l)),
            property: propertyOf(step.draft),
          };
          try {
            await jira.editIssue(step.issue.key, edit);
          } catch (err) {
            // The edit screen can lack the due date field even when the create screen has it.
            if (edit.duedate === undefined || !dueDateRejected(err)) throw err;
            await jira.editIssue(step.issue.key, { ...edit, duedate: undefined });
          }
          if (step.returned) await jira.addComment(step.issue.key, paragraphDoc(adfText("Deadline Radar found this again at commit "), adfCode(sha7), adfText(".")));
          summary.updated.push(step.issue.key);
          break;
        }
        case "gone": {
          await jira.addComment(
            step.issue.key,
            paragraphDoc(adfText("Deadline Radar no longer finds this in the code at commit "), adfCode(sha7), adfText(". If the fix is in, this item can be closed.")),
          );
          await jira.setProperty(step.issue.key, { ...step.issue.property, goneAt: scan.source.sha });
          summary.gone.push(step.issue.key);
          break;
        }
      }
    } catch (err) {
      if (fatal(err)) throw err;
      const label = step.kind === "gone" ? step.issue.key : step.draft.summary;
      summary.failed.push({ summary: label, message: err instanceof Error ? err.message : String(err) });
    }
  }
  summary.dueDateUnavailable = dueOk === false;
  return summary;
}
