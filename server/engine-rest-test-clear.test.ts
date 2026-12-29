// A person's passing Test ends an engine's rest whatever its reason
// (server/engine-rest.ts, clear(instanceId, "test")), and the history says
// it was a test. Only an auth_failed rest ends by itself on a sign-in.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EngineRestStore } from "./engine-rest.ts";

describe("EngineRestStore.clear(instanceId, \"test\")", () => {
  let dir: string;
  let now: number;
  const store = () => new EngineRestStore(dir, () => now);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omb-engine-rest-test-clear-"));
    now = Date.parse("2026-12-23T15:00:00Z");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("leaves an out-of-tokens or provider-error rest alone on a detected sign-in", () => {
    const rests = store();
    rests.rest("grok", "owner@example.test", "usage_limited");
    rests.rest("opencode", undefined, "provider_error");
    now += 10_000;
    rests.noteEngines([{ instanceId: "grok", authenticated: true, account: "owner@example.test" }, { instanceId: "opencode", authenticated: true }]);
    expect(rests.resting("grok", "owner@example.test")).toBeDefined();
    expect(rests.resting("opencode")).toBeDefined();
  });

  it("ends a rest of any reason and records that a person's test ended it", () => {
    const rests = store();
    rests.rest("grok", "owner@example.test", "usage_limited");
    rests.rest("opencode", undefined, "provider_error");
    now += 10_000;
    rests.clear("grok", "test");
    rests.clear("opencode", "test");
    expect(rests.resting("grok", "owner@example.test")).toBeUndefined();
    expect(rests.resting("opencode")).toBeUndefined();
    expect(rests.historyRecords().filter((record) => record.endedBy === "test").map((record) => record.instanceId).sort()).toEqual(["grok", "opencode"]);
    expect(rests.historyRecords().every((record) => record.endedAt === now)).toBe(true);
  });

  it("keeps the test's mark across a restart", () => {
    const rests = store();
    rests.rest("grok", "owner@example.test", "usage_limited");
    rests.clear("grok", "test");
    expect(store().historyRecords()[0]).toMatchObject({ instanceId: "grok", reason: "usage_limited", endedBy: "test" });
  });
});
