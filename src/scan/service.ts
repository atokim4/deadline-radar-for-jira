import { parseRepoInput, refLabel } from "../repos/input";
import { loadRepo, type LoadOptions } from "../repos/load";
import { repoKey, type RepoSource } from "../repos/loaded";
import type { CheckerId } from "../scanner/lib/types";
import { draftItems, type ItemDraft } from "./items";
import { runChecks } from "./registry";

export interface ScanOptions extends LoadOptions {
  today: string;
  bufferDays: number;
  only?: readonly CheckerId[];
}

/** What a scan returns to the UI, the agent and storage. Plain JSON: no Maps, no class instances. */
export interface ScanResult {
  repo: string;
  label: string;
  source: RepoSource;
  scannedAt: string;
  today: string;
  filesListed: number;
  filesRead: number;
  /** Paths whose text was read: a finding can only be called fixed if its file is among them. */
  readPaths: string[];
  /** Every path in the repo at the scanned commit. Used by the sync, not stored (compactScan empties it). */
  listedPaths: string[];
  /** Files the checks would look at that the read plan left out (size limits, file count). */
  filesSkipped: number;
  /** The host cut the file list short, or files couldn't be downloaded: a clean result is not a guarantee. */
  partial: boolean;
  checkersRun: { id: CheckerId; name: string; version?: string; findings: number; notes: string[] }[];
  notUsed: CheckerId[];
  items: ItemDraft[];
}

/** Loads a public repo, runs every checker on it and turns the findings into work item drafts. */
export async function scanRepo(input: unknown, opts: ScanOptions): Promise<ScanResult> {
  const ref = parseRepoInput(input);
  const repo = await loadRepo(ref, opts);
  const report = runChecks(repo, opts.today, opts.only);
  const skipped = Object.values(repo.plan.skipped).reduce((a, b) => a + b, 0);
  return {
    repo: repoKey(repo.source),
    label: refLabel(ref),
    source: repo.source,
    scannedAt: new Date().toISOString(),
    today: opts.today,
    filesListed: repo.paths.length,
    filesRead: repo.texts.size,
    readPaths: [...repo.texts.keys()].sort(),
    listedPaths: repo.paths,
    filesSkipped: skipped,
    partial: repo.listTruncated || repo.unreadable.length > 0,
    checkersRun: report.checkers.map((c) => ({ id: c.id, name: c.name, version: c.version, findings: c.findings.length, notes: c.notes })),
    notUsed: report.notUsed,
    items: draftItems(repo.source, report, { today: opts.today, bufferDays: opts.bufferDays }),
  };
}
