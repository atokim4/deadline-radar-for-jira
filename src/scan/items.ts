import { createHash } from "node:crypto";
import { fileUrl, repoKey, type RepoSource } from "../repos/loaded";
import type { CheckerId, Finding, Severity } from "../scanner/lib/types";
import { daysBetween, dueDate, resolveDeadline, type ResolvedDeadline } from "./deadlines";
import type { ScanReport } from "./registry";

/** One line of evidence inside a work item. */
export interface Evidence {
  rule: string;
  title: string;
  severity: Severity;
  line: number;
  message: string;
  snippet?: string;
  url: string;
  /** Matched by a text pattern, not a syntax check: worth a look, not proof. */
  approx: boolean;
}

/**
 * What one Jira work item will say: every finding of one deadline in one file of one repo.
 * Grouping by file keeps items small enough to assign, and line numbers out of the identity, so a rescan after
 * unrelated edits finds the same item.
 */
export interface ItemDraft {
  /** Stable across rescans: repo + deadline + file. Stored on the work item to update it instead of duplicating. */
  fingerprint: string;
  repo: string;
  checker: CheckerId;
  checkerName: string;
  deadline: ResolvedDeadline;
  /** YYYY-MM-DD or null. */
  due: string | null;
  file: string;
  fileUrl: string;
  evidence: Evidence[];
  /** Distinct fixes and why-texts of the rules involved, in rule order. */
  steps: { rule: string; title: string; why: string; fix: string; sourceUrl: string }[];
  /** The CLI that fixes or re-checks this on a local checkout. */
  cli?: { label: string; command: string };
  severity: Severity;
  summary: string;
}

export const FINGERPRINT_VERSION = "v1";

export function fingerprintOf(repo: string, deadlineId: string, file: string): string {
  return createHash("sha256").update(`${FINGERPRINT_VERSION}\n${repo}\n${deadlineId}\n${file}`).digest("hex").slice(0, 20);
}

const RANK: Record<Severity, number> = { error: 0, warning: 1, note: 2 };
/** Jira's summary field holds 255 characters. */
const MAX_SUMMARY = 255;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "GPT-4o and GPT-4.1 shut down 2027-01-14: 3 lines in api/chat.ts" */
export function summaryOf(deadline: ResolvedDeadline, count: number, file: string, today: string): string {
  const when = !deadline.date
    ? " (no fixed date)"
    : deadline.date < today
      ? ` (in effect since ${deadline.date})`
      : ` ${deadline.approx ? "about " : ""}${deadline.date}`;
  const head = `${deadline.name}${when}: ${plural(count, "line")} in `;
  const room = MAX_SUMMARY - head.length;
  const shown = file.length <= room ? file : `...${file.slice(file.length - room + 3)}`;
  return head + shown;
}

export interface DraftOptions {
  today: string;
  /** Days before the deadline the work item is due. */
  bufferDays: number;
}

/** Turns a scan into work item drafts, nearest due date first. Pure: no I/O. */
export function draftItems(source: RepoSource, report: ScanReport, opts: DraftOptions): ItemDraft[] {
  const repo = repoKey(source);
  const groups = new Map<string, { checker: ScanReport["checkers"][number]; deadline: ResolvedDeadline; file: string; findings: Finding[] }>();
  for (const checker of report.checkers) {
    for (const f of checker.findings) {
      const deadline = resolveDeadline(checker, f);
      if (!deadline) continue;
      const key = `${deadline.id}\n${f.file}`;
      const group = groups.get(key) ?? { checker, deadline, file: f.file, findings: [] };
      group.findings.push(f);
      groups.set(key, group);
    }
  }

  const drafts: ItemDraft[] = [...groups.values()].map(({ checker, deadline, file, findings }) => {
    findings.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
    const steps = new Map<string, ItemDraft["steps"][number]>();
    for (const f of findings) {
      if (!steps.has(f.rule)) steps.set(f.rule, { rule: f.rule, title: f.title, why: f.why, fix: f.fix, sourceUrl: f.sourceUrl });
    }
    const lines = new Set(findings.map((f) => f.line)).size;
    return {
      fingerprint: fingerprintOf(repo, deadline.id, file),
      repo,
      checker: checker.id,
      checkerName: checker.name,
      deadline,
      due: dueDate(deadline, opts.today, opts.bufferDays),
      file,
      fileUrl: fileUrl(source, file),
      evidence: findings.map((f) => ({
        rule: f.rule,
        title: f.title,
        severity: f.severity,
        line: f.line,
        message: f.message,
        snippet: f.snippet,
        url: fileUrl(source, file, f.line),
        approx: f.approx === true,
      })),
      steps: [...steps.values()],
      cli: checker.cli,
      severity: findings.reduce<Severity>((worst, f) => (RANK[f.severity] < RANK[worst] ? f.severity : worst), "note"),
      summary: summaryOf(deadline, lines, file, opts.today),
    };
  });

  // Dated items by due date, undated last; then by file for a stable order.
  return drafts.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.file.localeCompare(b.file) || a.deadline.id.localeCompare(b.deadline.id));
}

/** Days left until the deadline (negative once passed), or null when it has no date. */
export const daysLeft = (draft: Pick<ItemDraft, "deadline">, today: string): number | null =>
  draft.deadline.date ? daysBetween(today, draft.deadline.date) : null;
