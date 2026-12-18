import * as deno from "../scanner/checkers/deno";
import * as gemini from "../scanner/checkers/gemini";
import * as googleCse from "../scanner/checkers/google-cse";
import * as llm from "../scanner/checkers/llm";
import * as n8n from "../scanner/checkers/n8n";
import * as node26 from "../scanner/checkers/node26";
import * as pg18 from "../scanner/checkers/pg18";
import * as preflight from "../scanner/checkers/preflight";
import * as prisma from "../scanner/checkers/prisma";
import * as supabase from "../scanner/checkers/supabase";
import type { CheckerId, CheckerReport } from "../scanner/lib/types";
import type { LoadedRepo } from "../repos/loaded";

export interface CheckerEntry {
  id: CheckerId;
  name: string;
  /** A cheap superset test on the loaded files: when it fails the engine can't find anything and is skipped. */
  uses?: (repo: LoadedRepo) => boolean;
  check: (repo: LoadedRepo, today: string) => CheckerReport;
}

const anyText = (repo: LoadedRepo, re: RegExp, path: (p: string) => boolean = () => true) =>
  [...repo.texts].some(([p, text]) => path(p) && re.test(text));
const anyPath = (repo: LoadedRepo, re: RegExp) => repo.paths.some((p) => re.test(p));

// Same order and the same `uses` tests as the web scanner (upgrade-check-web src/lib/checks.ts), loaded eagerly:
// a Forge function is one bundle, so lazy chunks would buy nothing.
export const CHECKERS: readonly CheckerEntry[] = [
  { id: "supabase-cli-v3", name: "Supabase CLI v3", check: supabase.check },
  { id: "node26", name: "Node.js 26 LTS", check: node26.check },
  { id: "preflight", name: "Supabase platform changes", check: preflight.check },
  {
    id: "prisma",
    name: "Prisma Accelerate shutdown",
    uses: (r) => anyPath(r, /\.prisma$/) || anyText(r, /@prisma\/|prisma:\/\/|accelerate\.prisma-data\.net|prisma(?:@[\w.^~-]+)?\s+generate/),
    check: prisma.check,
  },
  {
    id: "llm",
    name: "OpenAI and Claude model retirements",
    uses: (r) => anyText(r, /gpt-|claude|anthropic|\bo[134]\b|\bo[34]-mini|dall-e|davinci|babbage|computer-use/i),
    check: llm.check,
  },
  { id: "gemini-25", name: "Gemini 2.5 on the Gemini API", uses: (r) => anyText(r, /gemini-2\.5-/), check: gemini.check },
  {
    id: "google-cse",
    name: "Google Custom Search JSON API",
    uses: (r) => anyText(r, /customsearch|GoogleSearch|GoogleCustomSearch|google_custom_search|GOOGLE_CSE|GOOGLE_SEARCH_ENGINE_ID|\.cse\(\)/),
    check: googleCse.check,
  },
  {
    id: "deno",
    name: "Deno Deploy and Val Town",
    uses: (r) => anyPath(r, /(?:^|\/)deno\.jsonc?$/) || anyText(r, /\bDeno\.|deployctl|deno\s+deploy|esm\.town|val\.town|\$fresh\//),
    check: deno.check,
  },
  { id: "pg18", name: "Postgres 18 in Docker", uses: (r) => anyText(r, /postgres|postgis|pgvector|timescale/i), check: pg18.check },
  { id: "n8n", name: "n8n 3.0 workflows", uses: (r) => anyText(r, /"(?:n8n-nodes-|@n8n\/)/, (p) => p.endsWith(".json")), check: n8n.check },
];

export const CHECKER_IDS = CHECKERS.map((c) => c.id);

export interface ScanReport {
  checkers: CheckerReport[];
  /** Checkers whose subject doesn't appear in the files that were read, so they didn't run. */
  notUsed: CheckerId[];
  /** The day date-based checks were evaluated on (YYYY-MM-DD, UTC). */
  today: string;
}

/** Runs the checkers (all, or only `only`) on a loaded repo. Pure: no I/O. */
export function runChecks(repo: LoadedRepo, today: string, only?: readonly CheckerId[]): ScanReport {
  const chosen = CHECKERS.filter((c) => !only?.length || only.includes(c.id));
  const active = chosen.filter((c) => !c.uses || c.uses(repo));
  return {
    checkers: active.map((c) => c.check(repo, today)),
    notUsed: chosen.filter((c) => !active.includes(c)).map((c) => c.id),
    today,
  };
}
