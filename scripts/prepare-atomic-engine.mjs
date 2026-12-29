// Stage a platform's bundled Atomic Engine into dist-native/atomic-engine
// for electron-builder to copy as an extraResource. Runs from a clean
// atomic-engine checkout; no auth or tokens are read.
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = resolve(join(fileURLToPath(import.meta.url), "..", ".."));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: "inherit", ...opts });
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed ${r.status}`);
}

function parseArgs(argv) {
  const v = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i+1] : undefined; };
  const engine = v("--engine") ?? resolve(join(root, "..", "atomic-engine"));
  const platform = v("--platform") ?? `${process.platform}-${process.arch}`;
  // normalize darwin-x64 etc to engine platform key
  const map = { "darwin-arm64": "darwin-arm64", "darwin-x64": "darwin-x64", "linux-x64": "linux-x64", "linux-arm64": "linux-arm64", "win32-x64": "win32-x64" };
  const key = map[platform] ?? platform;
  return { engine: resolve(engine), platform: key, out: resolve(v("--out") ?? join(root, "dist-native", "atomic-engine")) };
}

const opts = parseArgs(process.argv.slice(2));
const { engine, platform, out } = opts;
console.log(`[prepare-atomic-engine] engine=${engine} platform=${platform} out=${out}`);

// Build exactly one platform's archive
import { readdirSync } from "node:fs";
const buildOut = join(out, ".build");
mkdirSync(buildOut, { recursive: true });
run("node", [join(root, "scripts/build-atomic-engine.mjs"), "--engine", engine, "--out", buildOut, "--platform", platform], { cwd: root });
const jsons = readdirSync(buildOut).filter(n => n.startsWith("atomic-engine-") && n.endsWith(".json") && !n.includes(".work"));
if (jsons.length !== 1) throw new Error(`expected one manifest, got ${jsons.join(", ") || "none"}`);
const manifest = JSON.parse(readFileSync(join(buildOut, jsons[0]), "utf8"));
const file = manifest.files.find(f => f.platform === platform);
if (!file) throw new Error(`no file for ${platform} in manifest`);
const archive = join(buildOut, file.file);
if (!existsSync(archive)) throw new Error(`missing ${archive}`);
const stage = join(out, platform);
rmSync(stage, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
run("tar", ["-xzf", archive, "-C", stage]);
console.log(`[prepare-atomic-engine] staged ${platform} ${file.file} at ${join(stage, "atomic-engine")}`);
