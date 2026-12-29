// The record that says "the whole gate passed on this exact commit".
//
// GitHub Actions is off for this organization, so nothing runs the checks on
// its own any more. `pnpm gate` (scripts/gate.mjs) runs all of them and, only
// when every one passes on a clean tree, writes a record named after the
// commit. The Mac release refuses to publish a commit that has no record, so
// a release can no longer be cut from a commit whose tests were never run or
// were red. The record lives in the repository's shared git folder: every
// worktree of this clone sees it, and it is never committed or pushed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const GATE_SCHEMA = 1;

/** Every check a commit must pass, in the order they run (cheapest first). */
export const GATE_STEPS = [
  { name: "typecheck", command: ["pnpm", "typecheck"] },
  { name: "lint", command: ["pnpm", "lint"] },
  { name: "locales", command: ["pnpm", "i18n:check"] },
  { name: "contrast", command: ["pnpm", "check:contrast"] },
  { name: "build", command: ["pnpm", "exec", "vite", "build"] },
  { name: "mcp-bridge-build", command: ["pnpm", "build:mcp-remote"] },
  { name: "electron-tests", command: ["pnpm", "test:electron"] },
  { name: "unit-tests", command: ["pnpm", "exec", "vitest", "run"] },
];

export function gateRecordPath(gitCommonDir, sha) {
  return join(gitCommonDir, "atomic-gate", `${sha}.json`);
}

export function writeGateRecord(gitCommonDir, record) {
  const path = gateRecordPath(gitCommonDir, record.sha);
  mkdirSync(join(gitCommonDir, "atomic-gate"), { recursive: true });
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`);
  return path;
}

/** The record for a commit, or null when there is none or it cannot be read. */
export function readGateRecord(gitCommonDir, sha) {
  const path = gateRecordPath(gitCommonDir, sha);
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
}

/** Why this commit may not be released; null when its gate record is good. */
export function gateRefusal(sha, record, steps = GATE_STEPS) {
  const rerun = "run `pnpm gate` on this commit";
  if (!record) return `no passing gate record for ${sha.slice(0, 9)}: ${rerun}`;
  if (record.schema !== GATE_SCHEMA || record.sha !== sha) return `the gate record is not for ${sha.slice(0, 9)}: ${rerun}`;
  const passed = new Set((Array.isArray(record.steps) ? record.steps : []).filter((step) => step?.ok === true).map((step) => step.name));
  const missing = steps.map((step) => step.name).filter((name) => !passed.has(name));
  if (missing.length > 0) return `the gate record for ${sha.slice(0, 9)} lacks ${missing.join(", ")}: ${rerun}`;
  return null;
}
