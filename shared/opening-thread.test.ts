import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { openingThreadId, type OpeningCandidate } from "./opening-thread.ts";

// The iPhone reads the same file (OpeningThreadTests.swift), so a bot opens
// on the same conversation on every device.
const FIXTURE = join(import.meta.dirname, "../ios/Tests/CompanionCoreTests/Fixtures/opening-thread.json");
const { cases } = JSON.parse(readFileSync(FIXTURE, "utf8")) as {
  cases: Array<{ name: string; tasks: OpeningCandidate[]; expected: string | null }>;
};

describe("where opening a bot lands", () => {
  it("has the shared cases", () => {
    expect(cases.length).toBeGreaterThanOrEqual(10);
  });

  it.each(cases.map((fixture) => [fixture.name, fixture] as const))("%s", (_name, fixture) => {
    expect(openingThreadId({ tasks: fixture.tasks }) ?? null).toBe(fixture.expected);
  });

  it("treats a bot with no task list like one with none", () => {
    expect(openingThreadId({})).toBeUndefined();
  });
});
