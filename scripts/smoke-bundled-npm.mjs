// Run the npm a package ships, the way the packaged server does: extract
// Resources/npm/npm-<version>.tgz (server/bundled-npm.ts, SHA-512 checked)
// into a throwaway data folder, then run `npm --version` on the given
// executable (the packaged app with ELECTRON_RUN_AS_NODE=1, or this Node).
//
//   node scripts/smoke-bundled-npm.mjs --resources <Resources dir> [--exec <app executable>]
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { BUNDLED_NPM_VERSION, ensureBundledNpm } from "../server/bundled-npm.ts";

const args = process.argv.slice(2);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};
const resources = value("--resources");
if (!resources) {
  console.error("usage: node scripts/smoke-bundled-npm.mjs --resources <dir> [--exec <executable>]");
  process.exit(2);
}
const exec = value("--exec") ? resolve(value("--exec")) : process.execPath;
const data = mkdtempSync(join(tmpdir(), "atomic-npm-smoke-"));
try {
  const cli = ensureBundledNpm({ resourcesPath: resolve(resources), baseDir: data });
  if (!cli) throw new Error(`no npm archive in ${resources}/npm`);
  const result = spawnSync(exec, [cli, "--version"], {
    encoding: "utf8",
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
    timeout: 120_000,
  });
  const out = (result.stdout ?? "").trim();
  if (result.status !== 0 || out !== BUNDLED_NPM_VERSION) {
    throw new Error(`npm --version via ${exec} exited ${result.status} with "${out}"\n${result.stderr ?? ""}${result.error ?? ""}`);
  }
  console.log(`bundled npm ${out} runs from ${cli} via ${exec}`);
} finally {
  rmSync(data, { recursive: true, force: true });
}
