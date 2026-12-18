import { createHash } from "node:crypto";
import { parseRepoInput, refLabel } from "../repos/input";
import { RepoError } from "../repos/errors";
import type { ScanResult } from "../scan/service";
import type { SyncSummary } from "../jira/sync";

/** The subset of @forge/kvs the app uses; tests pass a Map-backed fake. */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  /** Every entry whose key starts with `prefix`, all pages. */
  list<T>(prefix: string): Promise<{ key: string; value: T }[]>;
}

export const MAX_REPOS = 10;
export const DEFAULT_BUFFER = 14;
/** KVS caps a value at 240 KiB; a stored scan stays well under it. */
export const MAX_STORED_BYTES = 200 * 1024;
/** Evidence lines kept per item in storage. Work items and the agent read the live scan, not this copy. */
export const STORED_EVIDENCE = 20;

export interface ProjectSettings {
  projectId: string;
  projectKey: string;
  /** Normalised repo inputs, e.g. `acme/chat` or `bitbucket:team/api@main`. */
  repos: string[];
  bufferDays: number;
  /** Work type for new items; null until someone picks one. */
  issueTypeId: string | null;
  /** The weekly rescan also creates and updates work items, not just the findings list. */
  autoSync: boolean;
  updatedAt: string;
}

export type ScanState = "queued" | "running" | "done" | "failed";

export interface RepoScan {
  repo: string;
  state: ScanState;
  /** Who asked: a person on the project page or the weekly schedule. */
  trigger: "user" | "schedule";
  /** Set when the scan also writes work items. */
  sync: boolean;
  queuedAt: string;
  startedAt?: string;
  finishedAt?: string;
  error?: { kind: string; message: string };
  /** The last successful scan; kept while a new one is queued or running, and when it fails. */
  result?: ScanResult;
  /** What the last sync wrote. */
  syncSummary?: SyncSummary;
  syncedAt?: string;
  /** Work item ids created by a sync still in progress; found again if that sync dies half way. */
  pendingCreated?: string[];
}

// KVS keys allow letters, digits and `:._-#` plus spaces; repo names can hold more, so they are hashed.
const repoHash = (repo: string) => createHash("sha256").update(repo).digest("hex").slice(0, 24);
export const keys = {
  settings: (projectId: string) => `settings:${projectId}`,
  scan: (projectId: string, repo: string) => `scan:${projectId}:${repoHash(repo)}`,
};

/**
 * A day count from a form or a model: a whole number 0-180, as a number or digits in a string. Empty means the fallback;
 * anything else (true, [7], "1e1", "7.5") is undefined, so the caller can say what's wrong.
 */
export function wholeDays(raw: unknown, fallback: number): number | undefined {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return fallback;
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d{1,3}\s*$/.test(raw) ? Number(raw) : NaN;
  return Number.isInteger(n) && n >= 0 && n <= 180 ? n : undefined;
}

/** Checks and normalises what the settings form sends. Throws RepoError("input") with a message for the form. */
export function validateSettings(projectId: string, projectKey: string, raw: unknown, now: string): ProjectSettings {
  const input = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const list = Array.isArray(input.repos) ? input.repos : typeof input.repos === "string" ? input.repos.split(/[\n,]+/) : [];
  const repos: string[] = [];
  for (const entry of list) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    const ref = parseRepoInput(entry);
    const label = refLabel(ref);
    if (repos.includes(label)) continue;
    // Work items are keyed by repo, not branch: two branches of one repo would keep rewriting each other's items.
    const name = refLabel({ ...ref, ref: undefined });
    const twin = repos.find((r) => r === name || r.startsWith(`${name}@`));
    if (twin) throw new RepoError("input", `${twin} and ${label} are the same repository. Keep one branch per repository.`);
    repos.push(label);
  }
  if (repos.length > MAX_REPOS) throw new RepoError("input", `Up to ${MAX_REPOS} repositories per project; ${repos.length} were given.`);

  const buffer = wholeDays(input.bufferDays, DEFAULT_BUFFER);
  if (buffer === undefined) throw new RepoError("input", "Buffer must be a whole number of days from 0 to 180.");

  const type = input.issueTypeId;
  if (type !== undefined && type !== null && type !== "" && (typeof type !== "string" || !/^\d{1,18}$/.test(type))) {
    throw new RepoError("input", "Pick a work type from the list.");
  }
  return {
    projectId,
    projectKey,
    repos,
    bufferDays: buffer,
    issueTypeId: typeof type === "string" && type ? type : null,
    autoSync: input.autoSync === true,
    updatedAt: now,
  };
}

/** A scan cut down for storage: fewer evidence lines per item, then fewer items, until it fits. */
export function compactScan(result: ScanResult): ScanResult {
  let evidence = STORED_EVIDENCE;
  let items = result.items;
  for (;;) {
    const compact: ScanResult = { ...result, listedPaths: [], items: items.map((i) => ({ ...i, evidence: i.evidence.slice(0, evidence).map((e) => ({ ...e, snippet: e.snippet?.slice(0, 200) })) })) };
    if (Buffer.byteLength(JSON.stringify(compact)) <= MAX_STORED_BYTES) return compact;
    if (evidence > 2) evidence = Math.floor(evidence / 2);
    else if (items.length) items = items.slice(0, Math.floor(items.length / 2));
    else return { ...compact, readPaths: [], checkersRun: compact.checkersRun.map((c) => ({ ...c, notes: [] })) };
  }
}

export class Store {
  constructor(private readonly kv: KeyValueStore) {}

  settings(projectId: string) {
    return this.kv.get<ProjectSettings>(keys.settings(projectId));
  }

  saveSettings(settings: ProjectSettings): Promise<void> {
    return this.kv.set(keys.settings(settings.projectId), settings);
  }

  /** Projects with at least one repo configured: what the weekly rescan walks. One key per project, so no shared list to race on. */
  async configuredProjects(): Promise<ProjectSettings[]> {
    const all = await this.kv.list<ProjectSettings>("settings:");
    return all.map((e) => e.value).filter((s) => s.repos.length > 0);
  }

  scan(projectId: string, repo: string) {
    return this.kv.get<RepoScan>(keys.scan(projectId, repo));
  }

  async scans(projectId: string, repos: readonly string[]): Promise<RepoScan[]> {
    const found = await Promise.all(repos.map((r) => this.scan(projectId, r)));
    return found.filter((s): s is RepoScan => s !== undefined);
  }

  async putScan(projectId: string, scan: RepoScan): Promise<void> {
    await this.kv.set(keys.scan(projectId, scan.repo), scan.result ? { ...scan, result: compactScan(scan.result) } : scan);
  }

  forgetScan(projectId: string, repo: string) {
    return this.kv.delete(keys.scan(projectId, repo));
  }
}
