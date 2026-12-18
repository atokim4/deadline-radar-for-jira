import { RepoError } from "../repos/errors";
import type { Fetch } from "../repos/read";
import { scanRepo } from "../scan/service";
import { JiraError, type JiraPort } from "../jira/port";
import { syncItems } from "../jira/sync";
import type { ProjectSettings, RepoScan, Store } from "../store/store";

/** What one queue event asks for: scan one repo of one project, and maybe write its work items. */
export interface ScanEventBody {
  [key: string]: unknown;
  projectId: string;
  repo: string;
  sync: boolean;
  trigger: RepoScan["trigger"];
  /** Matches RepoScan.queuedAt: tells a fresh event from a stale or repeated one. */
  queuedAt: string;
}

export interface QueuePort {
  push(events: { body: ScanEventBody; concurrency?: { key: string; limit: number } }[]): Promise<unknown>;
}

export interface JobDeps {
  store: Store;
  jira: JiraPort;
  fetch: Fetch;
  queue: QueuePort;
  now: () => Date;
}

/**
 * A started scan with no news for this long is taken for dead (consumer timeout, crash): the page stops waiting for it
 * and a new request may replace it. Longer than the consumer's 300 s plus a 15-minute retry delay.
 */
export const RUN_STALE_MS = 25 * 60_000;
/**
 * A scan that never started waits behind the project's other repos (one at a time, up to 10 repos of 300 s each, plus
 * their retries), so it gets much longer before it counts as lost.
 */
export const QUEUE_STALE_MS = 2 * 3_600_000;

/** A queued or running scan that has stopped reporting. Running scans are timed from their start, waiting ones from the queueing. */
export function isStale(scan: Pick<RepoScan, "state" | "queuedAt" | "startedAt">, now: Date): boolean {
  if (scan.state !== "queued" && scan.state !== "running") return false;
  if (scan.startedAt) return now.getTime() - Date.parse(scan.startedAt) > RUN_STALE_MS;
  return now.getTime() - Date.parse(scan.queuedAt) > QUEUE_STALE_MS;
}
/** Scheduled triggers can fire twice: a repo queued by the schedule within this window is not queued again. */
const SCHEDULE_REPEAT_MS = 20 * 3_600_000;
/** Queue limit per push call. */
const PUSH_BATCH = 50;
/** Retries a scheduled scan gets for a network failure or a host rate limit. */
const MAX_RETRIES = 2;

export interface EnqueueResult {
  queued: string[];
  /** Already queued or running, or (for the schedule) scanned in the last hours. */
  skipped: string[];
}

/**
 * Marks each repo queued and pushes one event per repo. One event per project runs at a time (concurrency key),
 * so two syncs of the same project never race to create the same work item.
 */
export async function enqueueScans(deps: JobDeps, settings: ProjectSettings, repos: readonly string[], opts: { sync: boolean; trigger: RepoScan["trigger"] }): Promise<EnqueueResult> {
  const now = deps.now();
  const result: EnqueueResult = { queued: [], skipped: [] };
  const events: { body: ScanEventBody; concurrency: { key: string; limit: number } }[] = [];
  for (const repo of repos) {
    const last = await deps.store.scan(settings.projectId, repo);
    const age = last ? now.getTime() - Date.parse(last.queuedAt) : Infinity;
    const busy = last && (last.state === "queued" || last.state === "running") && !isStale(last, now);
    const repeat = opts.trigger === "schedule" && last?.trigger === "schedule" && age < SCHEDULE_REPEAT_MS;
    // A sync request upgrades a plain scan already in flight: let it through so the items get written.
    if ((busy && !(opts.sync && !last.sync)) || repeat) {
      result.skipped.push(repo);
      continue;
    }
    const queuedAt = now.toISOString();
    await deps.store.putScan(settings.projectId, {
      repo,
      state: "queued",
      trigger: opts.trigger,
      sync: opts.sync,
      queuedAt,
      result: last?.result,
      syncSummary: last?.syncSummary,
      syncedAt: last?.syncedAt,
      // Items a dead sync created before it stopped: the next sync must find them even if Jira's search doesn't yet.
      pendingCreated: last?.pendingCreated,
    });
    events.push({ body: { projectId: settings.projectId, repo, sync: opts.sync, trigger: opts.trigger, queuedAt }, concurrency: { key: `project-${settings.projectId}`, limit: 1 } });
    result.queued.push(repo);
  }
  for (let i = 0; i < events.length; i += PUSH_BATCH) {
    const batch = events.slice(i, i + PUSH_BATCH);
    try {
      await deps.queue.push(batch);
    } catch (err) {
      // Nothing will run these: say so instead of leaving them "queued" until the page gives up on them. A partial
      // success (Forge's PartialSuccessError) names the events it refused; the rest of that batch did go through.
      console.error("deadline-radar: queue push failed", err);
      const refused = refusedRepos(err);
      const lost = [...batch.filter((e) => !refused || refused.has(e.body.repo)), ...events.slice(i + PUSH_BATCH)];
      for (const e of lost) {
        const rec = await deps.store.scan(settings.projectId, e.body.repo);
        if (rec?.queuedAt === e.body.queuedAt) {
          await deps.store.putScan(settings.projectId, { ...rec, state: "failed", error: { kind: "network", message: "The scan couldn't be queued. Try again in a minute." } });
        }
      }
      const what = lost.length === events.length ? "The scan couldn't be queued." : `${lost.length} of ${events.length} scans couldn't be queued.`;
      throw new RepoError("network", `${what} Try again in a minute.`);
    }
  }
  return result;
}

/** Repos of the events a partially successful push refused, or undefined when the whole push failed. */
function refusedRepos(err: unknown): Set<string> | undefined {
  const failed = (err as { failedEvents?: unknown } | null)?.failedEvents;
  if (!Array.isArray(failed)) return undefined;
  return new Set(failed.map((f) => (f as { event?: { body?: { repo?: unknown } } }).event?.body?.repo).filter((r): r is string => typeof r === "string"));
}

export type EventOutcome =
  | { status: "done" | "failed" }
  | { status: "skipped"; reason: string }
  | { status: "retry"; afterSeconds: number };

/**
 * Runs one queued scan. Delivery is at least once, so it checks the stored state first: an event older than the
 * latest request, or one already finished, does nothing. Every write after the scan re-reads the record: if a newer
 * request was queued meanwhile, its state is kept and only the results are stored.
 */
export async function runScanEvent(deps: JobDeps, body: ScanEventBody, retryCount = 0): Promise<EventOutcome> {
  const { projectId, repo } = body;
  const settings = await deps.store.settings(projectId);
  if (!settings?.repos.includes(repo)) return { status: "skipped", reason: "repo no longer configured" };
  const last = await deps.store.scan(projectId, repo);
  if (last && last.queuedAt !== body.queuedAt) return { status: "skipped", reason: "a newer request replaced this one" };
  if (last && (last.state === "done" || last.state === "failed")) return { status: "skipped", reason: "already handled" };

  const start: RepoScan = last ?? { repo, state: "queued", trigger: body.trigger, sync: body.sync, queuedAt: body.queuedAt };
  await deps.store.putScan(projectId, { ...start, state: "running", startedAt: deps.now().toISOString(), error: undefined });

  /** Writes the outcome, unless the repo was removed or a newer request took over (then only results are kept). */
  const settle = async (patch: Partial<RepoScan>, final = true) => {
    const current = await deps.store.scan(projectId, repo);
    if (!current) return;
    if (current.queuedAt === body.queuedAt) {
      await deps.store.putScan(projectId, { ...current, ...patch, ...(final ? { finishedAt: deps.now().toISOString() } : {}) });
      return;
    }
    const keep: Partial<RepoScan> = {};
    if (patch.result) keep.result = patch.result;
    if (patch.syncSummary) Object.assign(keep, { syncSummary: patch.syncSummary, syncedAt: patch.syncedAt, pendingCreated: [] });
    // Mid-sync: the newer request must still learn about items this run created, or its sync could add them again.
    else if (patch.pendingCreated?.length) keep.pendingCreated = [...new Set([...(current.pendingCreated ?? []), ...patch.pendingCreated])];
    if (Object.keys(keep).length) await deps.store.putScan(projectId, { ...current, ...keep });
  };

  let result = start.result;
  try {
    const today = deps.now().toISOString().slice(0, 10);
    result = await scanRepo(repo, { fetch: deps.fetch, today, bufferDays: settings.bufferDays });
    if (!body.sync) {
      await settle({ state: "done", result, error: undefined });
      return { status: "done" };
    }
    if (!settings.issueTypeId) {
      await settle({ state: "failed", result, error: { kind: "settings", message: "Pick a work type in the settings before creating work items." } });
      return { status: "failed" };
    }
    // Items made by the last sync, or by a run of this event that died half way: Jira's search may not list them yet.
    const created = [...(start.pendingCreated ?? []), ...(start.syncSummary?.createdIds ?? [])];
    const pending = [...(start.pendingCreated ?? [])];
    const syncSummary = await syncItems(deps.jira, { projectId: settings.projectId, issueTypeId: settings.issueTypeId }, result, {
      reconcileIds: created,
      onCreated: async (id) => {
        pending.push(id);
        await settle({ pendingCreated: [...pending] }, false);
      },
    });
    await settle({ state: "done", result, syncSummary, syncedAt: deps.now().toISOString(), pendingCreated: [], error: undefined });
    return { status: "done" };
  } catch (err) {
    const transient = err instanceof RepoError && (err.kind === "network" || err.kind === "rate-limited");
    if (transient && body.trigger === "schedule" && retryCount < MAX_RETRIES) {
      await settle({ state: "queued", error: { kind: err.kind, message: `${err.message} Retrying.` } }, false);
      const wait = err.retryAt ? Math.ceil((Date.parse(err.retryAt) - deps.now().getTime()) / 1000) : 120;
      return { status: "retry", afterSeconds: Math.min(900, Math.max(60, wait)) };
    }
    await settle({ state: "failed", result, error: describeError(err) });
    return { status: "failed" };
  }
}

function describeError(err: unknown): { kind: string; message: string } {
  if (err instanceof RepoError) return { kind: err.kind, message: err.message };
  if (err instanceof JiraError) return { kind: "jira", message: err.message };
  console.error("deadline-radar scan job failed", err);
  return { kind: "internal", message: "The scan failed inside the app. Try again; the app log has the details." };
}

/** The weekly rescan: every configured repo of every project, writing work items where the project opted in. */
export async function rescanAll(deps: JobDeps): Promise<{ projects: number; queued: number; skipped: number; failed: number }> {
  const totals = { projects: 0, queued: 0, skipped: 0, failed: 0 };
  for (const settings of await deps.store.configuredProjects()) {
    totals.projects++;
    const sync = settings.autoSync && settings.issueTypeId !== null;
    try {
      const r = await enqueueScans(deps, settings, settings.repos, { sync, trigger: "schedule" });
      totals.queued += r.queued.length;
      totals.skipped += r.skipped.length;
    } catch {
      // enqueueScans already marked this project's repos failed; the other projects still get their rescan.
      totals.failed++;
    }
  }
  return totals;
}
