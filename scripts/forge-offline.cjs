#!/usr/bin/env node
// Checks what `forge lint` and `forge deploy` would check, without an Atlassian login:
//   node scripts/forge-offline.cjs validate   manifest.yml against the Forge CLI's own schema and validators
//   node scripts/forge-offline.cjs bundle     builds src/index.ts with the CLI's webpack + ts-loader config into build/forge,
//                                             then loads the bundle and checks every manifest handler is exported
//   node scripts/forge-offline.cjs ui         builds every UI Kit resource with the CLI's native UI config into build/forge-ui
// Needs @forge/cli installed somewhere: set FORGE_CLI_DIR to the folder that holds node_modules/@forge/cli
// (default: the global npm root, i.e. after `npm i -g @forge/cli`).
"use strict";
const { execSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const app = path.resolve(__dirname, "..");
const cliRoot = process.env.FORGE_CLI_DIR
  ? path.join(process.env.FORGE_CLI_DIR, "node_modules")
  : execSync("npm root -g", { encoding: "utf8" }).trim();
const cli = path.join(cliRoot, "@forge/cli");
if (!fs.existsSync(cli)) {
  console.error(`@forge/cli not found in ${cliRoot}. Install it (npm i -g @forge/cli) or set FORGE_CLI_DIR.`);
  process.exit(2);
}
const dep = (name) => require(require.resolve(name, { paths: [cli] }));

async function validate() {
  const { FullValidationProcessor } = dep("@forge/manifest");
  const result = await new FullValidationProcessor({}).process(path.join(app, "manifest.yml"));
  for (const e of result.errors ?? []) console.log(`${e.level} manifest.yml:${e.line}: ${e.message}`);
  console.log(result.success ? "manifest OK" : "manifest INVALID");
  return result.success;
}

function bundle() {
  const bundler = path.dirname(require.resolve("@forge/bundler", { paths: [cli] }));
  const { getCommonWebpackConfig } = require(path.join(bundler, "config/common"));
  const { getCompiler } = require(path.join(bundler, "webpack"));
  const out = path.join(app, "build/forge");
  process.chdir(app);
  // The same settings the CLI's Node runtime bundler applies on top of the common config.
  const config = getCommonWebpackConfig({ appDirectory: app, entryPoints: [{ name: "index", path: path.join(app, "src/index.ts") }] });
  config.target = "node18";
  config.output.filename = "[name].cjs";
  config.output.path = out;
  config.module.rules.push({ test: /\.m?js$/, resolve: { fullySpecified: false } });
  return new Promise((resolve) => {
    getCompiler(config).run((err, stats) => {
      if (err) throw err;
      const info = stats.toJson({ all: false, errors: true, warnings: true, assets: true });
      for (const e of info.errors) console.log(`error: ${e.message}`);
      for (const w of info.warnings) console.log(`warning: ${w.message}`);
      if (stats.hasErrors()) return resolve(false);
      for (const a of info.assets) console.log(`${path.relative(app, path.join(out, a.name))} ${(a.size / 1024).toFixed(0)} KB`);
      const exported = require(path.join(out, "index.cjs"));
      const manifest = require("yaml").parse(fs.readFileSync(path.join(app, "manifest.yml"), "utf8"));
      const missing = manifest.modules.function.map((f) => f.handler.split(".")[1]).filter((h) => typeof exported[h] !== "function");
      if (missing.length) console.log(`handlers missing from the bundle: ${missing.join(", ")}`);
      else console.log(`bundle OK: ${manifest.modules.function.length} handlers exported`);
      resolve(missing.length === 0);
    });
  });
}

function ui() {
  const bundler = path.dirname(require.resolve("@forge/bundler", { paths: [cli] }));
  const { getNativeUiBuildConfig } = require(path.join(bundler, "config/nativeui"));
  const { getCompiler } = require(path.join(bundler, "webpack"));
  const manifest = require("yaml").parse(fs.readFileSync(path.join(app, "manifest.yml"), "utf8"));
  process.chdir(app);
  const builds = manifest.resources.map((r) => () => {
    const config = getNativeUiBuildConfig([{ name: r.key, path: path.join(app, r.path) }]);
    config.output.path = path.join(app, "build/forge-ui", r.key);
    return new Promise((resolve) => {
      getCompiler(config).run((err, stats) => {
        if (err) throw err;
        const info = stats.toJson({ all: false, errors: true, warnings: true, assets: true });
        for (const e of info.errors) console.log(`error: ${e.message}`);
        for (const w of info.warnings) console.log(`warning: ${w.message}`);
        const js = info.assets.filter((a) => a.name.endsWith(".js"));
        for (const a of js) console.log(`${r.key}: ${a.name} ${(a.size / 1024).toFixed(0)} KB`);
        resolve(!stats.hasErrors() && js.length > 0);
      });
    });
  });
  return builds.reduce((ok, build) => ok.then(async (prev) => (await build()) && prev), Promise.resolve(true)).then((ok) => {
    console.log(ok ? `ui OK: ${builds.length} resource(s) built` : "ui build FAILED");
    return ok;
  });
}

const mode = process.argv[2];
const run = mode === "validate" ? validate : mode === "bundle" ? bundle : mode === "ui" ? ui : null;
if (!run) {
  console.error("usage: node scripts/forge-offline.cjs validate|bundle|ui");
  process.exit(2);
}
Promise.resolve(run()).then((ok) => process.exit(ok ? 0 : 1));
