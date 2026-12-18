import type { RepoView, TimelineRow } from "../forge/page";
import type { SyncSummary } from "../jira/sync";

export type Tone = "removed" | "moved" | "inprogress" | "default" | "success";

/** "in effect 12 days ago", "today", "in 62 days", "no fixed date" */
export function daysLabel(row: Pick<TimelineRow, "daysLeft">): string {
  const d = row.daysLeft;
  if (d === null) return "no fixed date";
  if (d < 0) return `in effect ${-d} day${d === -1 ? "" : "s"} ago`;
  if (d === 0) return "today";
  return `in ${d} day${d === 1 ? "" : "s"}`;
}

/** Red once a date passed or is a week away, yellow inside 60 days, grey further out or undated. */
export function daysTone(row: Pick<TimelineRow, "daysLeft">): Tone {
  const d = row.daysLeft;
  if (d === null) return "default";
  if (d <= 7) return "removed";
  if (d <= 60) return "moved";
  return "default";
}

export const STATE_LABEL: Record<RepoView["state"], { text: string; tone: Tone }> = {
  never: { text: "not scanned", tone: "default" },
  queued: { text: "queued", tone: "inprogress" },
  running: { text: "scanning", tone: "inprogress" },
  done: { text: "scanned", tone: "success" },
  failed: { text: "failed", tone: "removed" },
  stalled: { text: "stalled, scan again", tone: "moved" },
};

const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** One line about what the last sync wrote, e.g. "2 created, 1 updated, 4 unchanged." */
export function syncLine(s: SyncSummary): string {
  const parts = [
    s.created.length && `${s.created.length} created`,
    s.updated.length && `${s.updated.length} updated`,
    s.unchanged && `${s.unchanged} unchanged`,
    s.gone.length && `${n(s.gone.length, "item")} no longer found (commented)`,
    s.closedStillFound.length && `${n(s.closedStillFound.length, "closed item")} still in the code`,
    s.failed.length && `${s.failed.length} failed`,
  ].filter(Boolean);
  const line = parts.length ? `${parts.join(", ")}.` : "Nothing to write.";
  return s.dueDateUnavailable ? `${line} The create screen has no due date field, so due dates were left empty.` : line;
}

/** "13 Nov, 14:05 UTC" from an ISO time; the page shows UTC because deadlines are UTC days. */
export function shortTime(iso: string | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const month = d.toLocaleString("en-GB", { month: "short", timeZone: "UTC" });
  return `${d.getUTCDate()} ${month}, ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`;
}

/** "read 94 of 286 files at abc1234" */
export function scanLine(r: RepoView): string {
  if (r.filesRead === undefined || !r.commit) return "";
  return `read ${r.filesRead} of ${n(r.filesListed ?? 0, "file")} at ${r.commit}`;
}
