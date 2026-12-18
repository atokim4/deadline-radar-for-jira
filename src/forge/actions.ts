import { fetch } from "@forge/api";
import { ForgeJiraPort } from "../jira/forge-port";
import { JiraError } from "../jira/port";
import { enqueueScans, type JobDeps } from "../jobs/scan-job";
import { RepoError } from "../repos/errors";
import { parseRepoInput, refLabel } from "../repos/input";
import { DEADLINES, READ_ON } from "../scanner/deadlines/data";
import { daysBetween } from "../scan/deadlines";
import { daysLeft } from "../scan/items";
import { CHECKER_IDS } from "../scan/registry";
import { scanRepo, type ScanResult } from "../scan/service";
import type { Limits } from "../scanner/lib/select";
import type { CheckerId } from "../scanner/lib/types";
import { wholeDays } from "../store/store";
import { accessOf, demand } from "./access";
import { forgeDeps } from "./deps";
import { utcToday } from "./today";

/** Default days between a work item's due date and the vendor's deadline. */
export const DEFAULT_BUFFER_DAYS = 14;
/**
 * Files an action reads. Action functions can't set a timeout and get Forge's default 25 seconds, so they read far fewer
 * files than the queue (which has 5 minutes) and the answer says how many were left out.
 */
export const ACTION_LIMITS: Limits = { files: 20, sql: 6, lockfiles: 2, workflows: 4 };
/** Findings listed per item in an action answer; the rest are counted. Keeps answers well under the 5 MB cap. */
const EVIDENCE_PER_ITEM = 5;

/** Rovo and MCP inputs come from a model: treat every field as unknown. */
type Payload = Record<string, unknown>;

export interface ActionError {
  error: { kind: string; message: string };
}

function failure(err: unknown): ActionError {
  if (err instanceof RepoError) return { error: { kind: err.kind, message: err.message } };
  if (err instanceof JiraError) return { error: { kind: err.status === 404 ? "not-found" : "jira", message: err.message } };
  console.error("deadline-radar action failed", err);
  return { error: { kind: "internal", message: "The scan failed inside the app. Try again; if it keeps failing, the app log has the details." } };
}

export function parseBuffer(raw: unknown): number {
  const n = wholeDays(raw, DEFAULT_BUFFER_DAYS);
  if (n === undefined) throw new RepoError("input", "bufferDays must be a whole number of days from 0 to 180.");
  return n;
}

export function parseCheckers(raw: unknown): CheckerId[] | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") throw new RepoError("input", "checkers must be a comma-separated list.");
  const ids = raw.split(",").map((s) => s.trim()).filter(Boolean);
  const unknown = ids.filter((id) => !(CHECKER_IDS as string[]).includes(id));
  if (unknown.length) throw new RepoError("input", `Unknown checker ${unknown.join(", ")}. Known: ${CHECKER_IDS.join(", ")}.`);
  return ids as CheckerId[];
}

/** The scan answer an agent can quote: totals, then each item with its first lines of evidence. */
export function scanAnswer(result: ScanResult) {
  return {
    repo: result.label,
    commit: result.source.sha,
    today: result.today,
    filesRead: result.filesRead,
    filesListed: result.filesListed,
    /** Files the checks would have looked at but the action left out to stay inside its time budget. */
    filesSkipped: result.filesSkipped,
    partial: result.partial,
    checkersRun: result.checkersRun.map((c) => `${c.name}: ${c.findings}`),
    items: result.items.map((i) => ({
      summary: i.summary,
      deadline: i.deadline.name,
      deadlineDate: i.deadline.date,
      daysLeft: daysLeft(i, result.today),
      due: i.due,
      file: i.file,
      severity: i.severity,
      evidence: i.evidence.slice(0, EVIDENCE_PER_ITEM).map((e) => ({ line: e.line, message: e.message, url: e.url })),
      moreEvidence: Math.max(0, i.evidence.length - EVIDENCE_PER_ITEM),
      fix: i.steps.map((s) => s.fix),
      cli: i.cli?.command,
      source: i.deadline.sourceUrl,
    })),
  };
}

/** rovo action / MCP tool `scan-repo`: scans one public GitHub or Bitbucket repo. Read-only. */
export async function scanRepoAction(payload: Payload) {
  try {
    const result = await scanRepo(payload.repo, {
      fetch,
      today: utcToday(),
      bufferDays: parseBuffer(payload.bufferDays),
      only: parseCheckers(payload.checkers),
      limits: ACTION_LIMITS,
    });
    return scanAnswer(result);
  } catch (err) {
    return failure(err);
  }
}

/** rovo action / MCP tool `list-deadlines`: the dated shutdowns the scanner knows, optionally up to a day. */
export function listDeadlinesAction(payload: Payload) {
  try {
    const today = utcToday();
    const before = payload.before;
    if (before !== undefined && before !== "" && (typeof before !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(before) || Number.isNaN(Date.parse(before)))) {
      throw new RepoError("input", "before must be a date like 2027-03-01.");
    }
    const rows = DEADLINES.filter((d) => !before || (d.date !== null && d.date <= (before as string))).map((d) => ({
      id: d.id,
      name: d.name,
      what: d.what,
      date: d.date,
      approx: d.approx === true,
      daysLeft: d.date ? daysBetween(today, d.date) : null,
      inEffect: d.date !== null && d.date <= today,
      checkers: d.checkers,
      source: d.source.url,
    }));
    return { today, datesCheckedOn: READ_ON, deadlines: rows };
  } catch (err) {
    return failure(err);
  }
}

/**
 * The project key: the one the user named, else the Jira project Rovo was opened in (payload.context.jira). Either way
 * the caller's own Jira permissions on it are checked before anything is queued.
 */
export function projectKeyOf(payload: Payload): string {
  const named = typeof payload.projectKey === "string" ? payload.projectKey.trim() : "";
  const context = payload.context as { jira?: { projectKey?: unknown } } | undefined;
  const fromContext = typeof context?.jira?.projectKey === "string" ? context.jira.projectKey.trim() : "";
  const key = (named || fromContext).toUpperCase();
  if (key && !/^[A-Z][A-Z0-9_]{0,254}$/.test(key)) throw new RepoError("input", `${key} doesn't look like a Jira project key (letters, digits and _, starting with a letter).`);
  return key;
}

export interface CreateItemsDeps {
  jobs: () => JobDeps;
  userJira: () => Pick<ForgeJiraPort, "myPermissions" | "projectByKey">;
}

const createItemsDefaults: CreateItemsDeps = { jobs: forgeDeps, userJira: ForgeJiraPort.asUser };

/**
 * rovo action / MCP tool `create-upgrade-items`: rescans a project's configured repos and creates or updates its
 * Deadline Radar work items. The work runs on the app's queue, so the answer says what was queued, not the keys.
 */
export async function createUpgradeItemsAction(payload: Payload, deps: CreateItemsDeps = createItemsDefaults) {
  try {
    const key = projectKeyOf(payload);
    if (!key) throw new RepoError("input", "Name the Jira project by its key, for example SHOP.");
    const user = deps.userJira();
    const project = await user.projectByKey(key);
    demand(await accessOf(user, project.id), "create");

    const jobs = deps.jobs();
    const settings = await jobs.store.settings(project.id);
    if (!settings?.repos.length) throw new RepoError("input", `Deadline Radar has no repositories set for ${project.key}. A project admin adds them on the project's Deadline Radar page.`);
    if (!settings.issueTypeId) throw new RepoError("input", `A project admin of ${project.key} has to pick a work type on the Deadline Radar page first.`);

    let repos = settings.repos;
    if (typeof payload.repo === "string" && payload.repo.trim()) {
      const wanted = refLabel(parseRepoInput(payload.repo));
      if (!repos.includes(wanted)) throw new RepoError("input", `${wanted} isn't one of ${project.key}'s repositories: ${repos.join(", ")}.`);
      repos = [wanted];
    }
    const result = await enqueueScans(jobs, settings, repos, { sync: true, trigger: "user" });
    return {
      project: project.key,
      queued: result.queued,
      alreadyRunning: result.skipped,
      note: "Work items are created or updated within a few minutes. Items from earlier syncs are found by their fingerprint and updated instead of added again.",
    };
  } catch (err) {
    return failure(err);
  }
}
