#!/usr/bin/env node
// Copies the detect-only scanner (engines + checkers) from upgrade-check-web into src/scanner/.
// Usage: node scripts/sync-scanner.mjs [<path to an upgrade-check-web checkout>]
//
// The browser build imports with `.ts` / `.js` extensions; Forge bundles with webpack, so every relative
// import is rewritten to an extensionless one that both webpack and vitest resolve. Nothing else is changed:
// src/scanner/ is generated, edit the source repo instead.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "..");
const from = resolve(process.argv[2] ?? join(root, "../../upgrade-check-web/project"));
if (!existsSync(join(from, "src/engines"))) throw new Error(`no src/engines in ${from}`);

const out = join(root, "src/scanner");
const tests = join(root, "test/scanner");
rmSync(out, { recursive: true, force: true });
rmSync(tests, { recursive: true, force: true });

cpSync(join(from, "src/engines"), join(out, "engines"), { recursive: true });
cpSync(join(from, "src/checkers"), join(out, "checkers"), { recursive: true });
mkdirSync(join(out, "lib"), { recursive: true });
// Only the pure lib files: loading repos (src/repos/) and running checkers (src/scan/) are this app's own code.
for (const f of ["types.ts", "select.ts"]) cpSync(join(from, "src/lib", f), join(out, "lib", f));
// The checkers take a LoadedRepo; this app defines it (and loads repos) in src/repos/.
writeFileSync(join(out, "lib/loader.ts"), 'export type { LoadedRepo } from "../../repos/loaded";\n');
// The deadline table (dates re-read on the vendors' pages) drives the work items' due dates.
cpSync(join(from, "src/deadlines/data.ts"), join(out, "deadlines/data.ts"));
cpSync(join(from, "test/checkers"), tests, { recursive: true });

const SPEC = /((?:from|import)\s*\(?\s*["'])(\.{1,2}\/[^"']+?)\.(?:ts|js)(["'])/g;
function rewrite(file, fn) {
  const before = readFileSync(file, "utf8");
  const after = fn(before);
  if (after !== before) writeFileSync(file, after);
}
function walk(dir, fn) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, fn);
    else if (p.endsWith(".ts")) fn(p);
  }
}
const stripExt = (text) => text.replace(SPEC, "$1$2$3");
walk(out, (p) => rewrite(p, stripExt));
// The checker tests import ../../src/checkers/x and ../helpers/repo; point them at the copied scanner.
walk(tests, (p) =>
  rewrite(p, (t) => stripExt(t).replaceAll("../../src/checkers/", "../../src/scanner/checkers/").replaceAll("../../src/lib/", "../../src/scanner/lib/")),
);

const source = JSON.parse(readFileSync(join(from, "package.json"), "utf8"));
const versions = JSON.parse(readFileSync(join(out, "engines/versions.json"), "utf8"));
writeFileSync(
  join(out, "SOURCE.json"),
  `${JSON.stringify({ from: source.name, version: source.version, engines: versions }, null, 2)}\n`,
);
console.log(`synced ${Object.keys(versions).length} engines from ${relative(root, from)} (${source.name} ${source.version})`);
