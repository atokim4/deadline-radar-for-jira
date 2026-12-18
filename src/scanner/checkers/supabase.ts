import { scanRepo } from "../engines/supabase-cli-v3/engine";
import { planFixes } from "../engines/supabase-cli-v3/fix";
import { guideLink, ruleMeta } from "../engines/supabase-cli-v3/rules";
import { classify } from "../engines/supabase-cli-v3/sources";
import type { SourceFile } from "../engines/supabase-cli-v3/types";
import { REPO_URL } from "../engines/supabase-cli-v3/version";
import versions from "../engines/versions.json";
import type { LoadedRepo } from "../lib/loader";
import type { CheckerReport } from "../lib/types";
import { diffOf, filesOf } from "./patch";

export function check(repo: LoadedRepo): CheckerReport {
  const files: SourceFile[] = filesOf(repo, classify);
  const result = scanRepo({ root: repo.name, files, paths: repo.paths, truncated: repo.listTruncated }, (p) => repo.texts.get(p));
  return {
    id: "supabase-cli-v3",
    name: "Supabase CLI v3",
    about: "Commands, flags and config.toml sections that CLI v3 removed or changed (released 2026-11-02).",
    version: versions["supabase-cli-v3"].version,
    repoUrl: REPO_URL,
    cli: { label: "Same checks on a local checkout", command: "npx github:atokim4/supabase-cli-v3-upgrade ." },
    rulesChecked: result.rules.length,
    findings: result.findings.map((f) => {
      const meta = ruleMeta(f.rule);
      return { ...f, title: meta.title, why: meta.why, fix: meta.fix, sourceUrl: guideLink(meta.section), diff: f.edits?.length ? diffOf(repo.texts, planFixes, [f]) : undefined };
    }),
    patch: diffOf(repo.texts, planFixes, result.findings),
    notes: [],
  };
}
