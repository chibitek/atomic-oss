#!/usr/bin/env node
// pnpm gate: every check a commit must pass before it is released, in one
// command, with a record of the pass (scripts/gate-record.mjs).
//
//   pnpm gate           run everything; write the record when all pass
//   pnpm gate --list    print the checks and stop
//
// It needs a clean working tree, so the record describes exactly one commit,
// and it stops at the first failing check. The unit suite runs one file at a
// time and takes about 45 minutes.
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { GATE_SCHEMA, GATE_STEPS, writeGateRecord } from "./gate-record.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args) => {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
};

if (process.argv.includes("--list")) {
  for (const step of GATE_STEPS) console.log(`${step.name}: ${step.command.join(" ")}`);
  process.exit(0);
}

const sha = git("rev-parse", "HEAD");
if (git("status", "--porcelain") !== "") {
  console.error("gate: the working tree has uncommitted changes. Commit them first: the record must describe one commit.");
  process.exit(1);
}

const startedAt = new Date().toISOString();
const steps = [];
for (const step of GATE_STEPS) {
  console.log(`\n== gate: ${step.name} (${step.command.join(" ")})`);
  const began = Date.now();
  const result = spawnSync(step.command[0], step.command.slice(1), { cwd: root, stdio: "inherit" });
  const ok = result.status === 0;
  steps.push({ name: step.name, command: step.command.join(" "), ok, seconds: Math.round((Date.now() - began) / 1000) });
  if (!ok) {
    console.error(`\ngate: ${step.name} failed. No record written for ${sha.slice(0, 9)}.`);
    process.exit(1);
  }
}

// A check that edits tracked files, or a commit made meanwhile, would make
// the record describe something other than what ran.
if (git("rev-parse", "HEAD") !== sha || git("status", "--porcelain") !== "") {
  console.error("gate: the checkout changed while the checks ran. No record written; run it again.");
  process.exit(1);
}

const path = writeGateRecord(git("rev-parse", "--path-format=absolute", "--git-common-dir"), {
  schema: GATE_SCHEMA, sha, node: process.version, platform: `${process.platform}-${process.arch}`,
  startedAt, finishedAt: new Date().toISOString(), steps,
});
console.log(`\ngate: all ${steps.length} checks passed on ${sha.slice(0, 9)}. Record: ${path}`);
