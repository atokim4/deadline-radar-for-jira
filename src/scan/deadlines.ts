import { DEADLINES, type Deadline } from "../scanner/deadlines/data";
import type { CheckerId, CheckerReport, Finding } from "../scanner/lib/types";

/** The date a finding has to be fixed by, and where that date comes from. */
export interface ResolvedDeadline {
  /** Stable id: a DEADLINES id, or `<checker>:<rule>[:<date>]` for dates only the finding knows. */
  id: string;
  /** Short name for summaries, e.g. "GPT-4o and GPT-4.1 shut down". */
  name: string;
  /** YYYY-MM-DD, or null when nothing breaks on a known day (n8n 3.0, upgrade hazards). */
  date: string | null;
  /** The vendor gave a period, not a day. */
  approx: boolean;
  sourceUrl: string;
}

/**
 * How a rule maps to a deadline when its message carries no date of its own:
 * a DEADLINES id, `null` (real work, but no day it breaks), or "skip" (informational, never a work item).
 * `"*"` covers the checker's other rules; without it they fall back to the checker's only deadline, or to null.
 */
const RULE_DEADLINES: Partial<Record<CheckerId, Record<string, string | null | "skip">>> = {
  llm: {
    // Swapping to gpt-6-luna is how you meet the GPT-4o date; these are what the swap breaks.
    "tools-effort": "gpt-4o",
    "tools-responses-only": "gpt-4o",
    "sampling-effort": "gpt-4o",
    "max-tokens": "gpt-4o",
    "default-effort": "gpt-4o",
    // Claude request shapes that newer models reject: they bite on whichever upgrade comes next.
    "first-block": null,
    sampling: null,
    "manual-thinking": null,
  },
  preflight: {
    "grants-missing": "supabase-grants",
    "grant-leak": "supabase-grants",
    "grant-broad": "supabase-grants",
    "server-adapter-removed": "supabase-server-adapters",
    "cron-job-direct-write": null,
  },
  deno: {
    "val-town": "val-town-read-only",
    "deploy-hosting": "deno-deploy",
    "deno-kv": "deno-deploy",
    "deno-cron": "deno-deploy",
    fresh: "deno-deploy",
    "deno-runtime": "skip",
  },
  pg18: {
    // eol-major carries its major's final-release date in the message. The upgrade-to-18 hazards apply on the
    // day you bump the image, which no vendor sets.
    "*": null,
  },
};

const ISO_DATE = /\b(20\d\d-[01]\d-[0-3]\d)\b/;
const byId = new Map(DEADLINES.map((d) => [d.id, d]));

const fromTable = (d: Deadline): ResolvedDeadline => ({ id: d.id, name: d.name, date: d.date, approx: d.approx === true, sourceUrl: d.source.url });

/**
 * The deadline a finding belongs to, or undefined for findings that are context, not work. In order: the rule's
 * own entry in RULE_DEADLINES, a date in the finding's message (a model's retirement day, a Postgres major's final
 * release), the checker's `"*"` entry, the checker's only deadline, and finally no date.
 */
export function resolveDeadline(checker: CheckerReport, finding: Finding): ResolvedDeadline | undefined {
  if (finding.severity === "note") return undefined;
  const ofChecker = DEADLINES.filter((d) => d.checkers.includes(checker.id));
  const rules = RULE_DEADLINES[checker.id] ?? {};
  const undated = (): ResolvedDeadline => ({ id: `${checker.id}:${finding.rule}`, name: finding.title, date: null, approx: false, sourceUrl: finding.sourceUrl });
  const named = (id: string): ResolvedDeadline => {
    const d = byId.get(id);
    if (!d) throw new Error(`RULE_DEADLINES names an unknown deadline "${id}"`);
    return fromTable(d);
  };

  // Explicit beats the message: some messages carry dates that aren't deadlines (an API version, a release day).
  if (finding.rule in rules) {
    const mapped = rules[finding.rule];
    return mapped === "skip" ? undefined : mapped ? named(mapped) : undated();
  }
  const dated = ISO_DATE.exec(finding.message)?.[1];
  if (dated) {
    const known = ofChecker.find((d) => d.date === dated);
    if (known) return fromTable(known);
    return { id: `${checker.id}:${finding.rule}:${dated}`, name: finding.title, date: dated, approx: false, sourceUrl: finding.sourceUrl };
  }
  if ("*" in rules) {
    const fallback = rules["*"];
    return fallback === "skip" ? undefined : fallback ? named(fallback) : undated();
  }
  return ofChecker.length === 1 ? fromTable(ofChecker[0]!) : undated();
}

const DAY_MS = 86_400_000;
const toDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`);

export const daysBetween = (from: string, to: string): number => Math.round((dayMs(to) - dayMs(from)) / DAY_MS);

/**
 * The due date for a work item: `bufferDays` before the deadline, never before today while the deadline is still
 * ahead, and the deadline itself once it has passed (Jira then shows the item overdue, which is the truth).
 * Null when the deadline has no date.
 */
export function dueDate(deadline: Pick<ResolvedDeadline, "date">, today: string, bufferDays: number): string | null {
  if (!deadline.date) return null;
  if (deadline.date < today) return deadline.date;
  const buffered = toDay(dayMs(deadline.date) - Math.max(0, Math.floor(bufferDays)) * DAY_MS);
  return buffered < today ? today : buffered;
}
