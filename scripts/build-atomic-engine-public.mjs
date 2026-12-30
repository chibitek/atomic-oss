// Public build script for Atomic Engine (OSS edition).
//
// Builds self-contained per-platform archives from upstream MIT-licensed
// NousResearch/hermes-agent (or a clean public engine checkout with no
// Chibitek-only defaults or house skills), reusing the pinned
// python-build-standalone + uv.lock + tirith packaging layout of
// scripts/build-atomic-engine.mjs.
//
// Usage:
//   node scripts/build-atomic-engine-public.mjs --engine <path-to-hermes-agent> [--out release-engine-oss] [--platform darwin-arm64,linux-x64]
//
// Publish the generated archives to a GitHub Release on chibitek/atomic-oss
// and point ATOMIC_ENGINE_RELEASE_URL (+ ATOMIC_ENGINE_RELEASE_SHA512) or
// server/editions/oss/atomic-engine-release.ts at those release assets.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILDER = join(HERE, "build-atomic-engine.mjs");

function parseArgs(argv) {
  const args = { engine: "", out: "release-engine-oss", platform: "" };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--engine" && argv[i + 1]) args.engine = argv[++i];
    else if (argv[i] === "--out" && argv[i + 1]) args.out = argv[++i];
    else if (argv[i] === "--platform" && argv[i + 1]) args.platform = argv[++i];
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));
if (!args.engine) {
  console.error("usage: node scripts/build-atomic-engine-public.mjs --engine <clean-hermes-agent-checkout> [--out <dir>] [--platform <list>]");
  process.exit(2);
}

const engineDir = resolve(args.engine);
if (existsSync(join(engineDir, "chibitek")) || existsSync(join(engineDir, "skills", "chibitek"))) {
  console.error("Refusing to build a public OSS engine archive from a checkout containing private chibitek/ or skills/chibitek/ folders.");
  console.error("Clone upstream https://github.com/NousResearch/hermes-agent (MIT) or a scrubbed public fork first.");
  process.exit(1);
}

const forward = [BUILDER, "--engine", engineDir, "--out", resolve(args.out)];
if (args.platform) forward.push("--platform", args.platform);

const result = spawnSync(process.execPath, forward, { stdio: "inherit" });
process.exit(result.status ?? 1);
