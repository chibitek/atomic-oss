import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { GATE_SCHEMA, GATE_STEPS, gateRecordPath, gateRefusal, readGateRecord, writeGateRecord } from "./gate-record.mjs";

const SHA = "9d609fa1d9be2c2dd35f0d24d4d9a09f51497272";
const passing = (overrides = {}) => ({
  schema: GATE_SCHEMA, sha: SHA, steps: GATE_STEPS.map((step) => ({ name: step.name, ok: true })), ...overrides,
});

const dirs = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function gitDir() {
  const dir = mkdtempSync(join(tmpdir(), "gate-record-"));
  dirs.push(dir);
  return dir;
}

describe("whether a commit may be released", () => {
  it("builds the bundled bridge before the unit suite that exercises it", () => {
    const bridge = GATE_STEPS.findIndex((step) => step.name === "mcp-bridge-build");
    expect(bridge).toBeGreaterThanOrEqual(0);
    expect(bridge).toBeLessThan(GATE_STEPS.findIndex((step) => step.name === "unit-tests"));
    expect(GATE_STEPS[bridge].command).toEqual(["pnpm", "build:mcp-remote"]);
  });
  it("allows a commit whose every check passed", () => {
    expect(gateRefusal(SHA, passing())).toBeNull();
  });

  it("refuses a commit the gate never ran on", () => {
    expect(gateRefusal(SHA, null)).toMatch(/no passing gate record for 9d609fa1d/);
  });

  it("refuses a record written for another commit", () => {
    expect(gateRefusal(SHA, passing({ sha: "0".repeat(40) }))).toMatch(/not for 9d609fa1d/);
  });

  it("refuses a record that lacks a check or holds a failed one", () => {
    const steps = passing().steps;
    expect(gateRefusal(SHA, passing({ steps: steps.slice(0, -1) }))).toMatch(/lacks unit-tests/);
    expect(gateRefusal(SHA, passing({ steps: steps.map((step) => (step.name === "lint" ? { ...step, ok: false } : step)) }))).toMatch(/lacks lint/);
    expect(gateRefusal(SHA, passing({ steps: "all good" }))).toMatch(/lacks typecheck/);
  });

  it("refuses a record from an older shape of the gate", () => {
    expect(gateRefusal(SHA, passing({ schema: GATE_SCHEMA - 1 }))).toMatch(/not for/);
  });
});

describe("the record on disk", () => {
  it("is found again by commit, and only by that commit", () => {
    const dir = gitDir();
    writeGateRecord(dir, passing());
    expect(gateRefusal(SHA, readGateRecord(dir, SHA))).toBeNull();
    expect(readGateRecord(dir, "1".repeat(40))).toBeNull();
  });

  it("reads a damaged record as no record", () => {
    const dir = gitDir();
    writeGateRecord(dir, passing());
    writeFileSync(gateRecordPath(dir, SHA), "{not json");
    expect(gateRefusal(SHA, readGateRecord(dir, SHA))).toMatch(/no passing gate record/);
  });
});
