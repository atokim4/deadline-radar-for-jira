import { daysBetween } from "../scan/deadlines";
import type { Severity } from "../scanner/lib/types";
import type { SyncSummary } from "../jira/sync";
import { isStale } from "../jobs/scan-job";
import { DEFAULT_BUFFER, type ProjectSettings, type RepoScan, type ScanState } from "../store/store";

/** One row of the timeline: a deadline, how far off it is, and how much of this project it touches. */
export interface TimelineRow {
  id: string;
  name: string;
  date: string | null;
  approx: boolean;
  daysLeft: number | null;
  inEffect: boolean;
  sourceUrl: string;
  items: number;
  repos: string[];
}

export interface RepoView {
  repo: string;
  /** "never" until a first scan was asked for; "stalled" when a queued or running scan stopped reporting. */
  state: ScanState | "never" | "stalled";
  sync: boolean;
  queuedAt?: string;
  finishedAt?: string;
  error?: { kind: string; message: string };
  commit?: string;
  filesRead?: number;
  filesListed?: number;
  partial?: boolean;
  items: { fingerprint: string; summary: string; due: string | null; file: string; fileUrl: string; severity: Severity; lines: number; firstUrl: string }[];
  syncSummary?: SyncSummary;
  syncedAt?: string;
}

export interface PageView {
  today: string;
  settings: Omit<ProjectSettings, "projectId" | "projectKey" | "updatedAt">;
  repos: RepoView[];
  timeline: TimelineRow[];
  /** A scan is queued or running: the page polls until this turns false. */
  busy: boolean;
}

export const DEFAULT_SETTINGS = { repos: [] as string[], bufferDays: DEFAULT_BUFFER, issueTypeId: null, autoSync: false };

/** What the project page shows, built from stored settings and scans. Pure, so it is tested without Forge. */
export function pageView(settings: ProjectSettings | undefined, scans: readonly RepoScan[], now: Date): PageView {
  const today = now.toISOString().slice(0, 10);
  const repos = settings?.repos ?? [];
  const byRepo = new Map(scans.map((s) => [s.repo, s]));
  const timeline = new Map<string, TimelineRow>();

  const views: RepoView[] = repos.map((repo) => {
    const scan = byRepo.get(repo);
    if (!scan) return { repo, state: "never", sync: false, items: [] };
    const r = scan.result;
    for (const item of r?.items ?? []) {
      const d = item.deadline;
      const row = timeline.get(d.id) ?? {
        id: d.id,
        name: d.name,
        date: d.date,
        approx: d.approx,
        daysLeft: d.date ? daysBetween(today, d.date) : null,
        inEffect: d.date !== null && d.date <= today,
        sourceUrl: d.sourceUrl,
        items: 0,
        repos: [],
      };
      row.items++;
      if (!row.repos.includes(repo)) row.repos.push(repo);
      timeline.set(d.id, row);
    }
    const stalled = isStale(scan, now);
    return {
      repo,
      state: stalled ? "stalled" : scan.state,
      sync: scan.sync,
      queuedAt: scan.queuedAt,
      finishedAt: scan.finishedAt,
      error: scan.error,
      commit: r?.source.sha.slice(0, 7),
      filesRead: r?.filesRead,
      filesListed: r?.filesListed,
      partial: r?.partial,
      items: (r?.items ?? []).map((i) => ({
        fingerprint: i.fingerprint,
        summary: i.summary,
        due: i.due,
        file: i.file,
        fileUrl: i.fileUrl,
        severity: i.severity,
        lines: new Set(i.evidence.map((e) => e.line)).size,
        firstUrl: i.evidence[0]?.url ?? i.fileUrl,
      })),
      syncSummary: scan.syncSummary,
      syncedAt: scan.syncedAt,
    };
  });

  // Already in effect first (most overdue on top), then the nearest date; undated last.
  const rows = [...timeline.values()].sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999") || a.name.localeCompare(b.name));
  return {
    today,
    settings: settings ? { repos: settings.repos, bufferDays: settings.bufferDays, issueTypeId: settings.issueTypeId, autoSync: settings.autoSync } : DEFAULT_SETTINGS,
    repos: views,
    timeline: rows,
    busy: views.some((v) => v.state === "queued" || v.state === "running"),
  };
}
