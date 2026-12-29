// The one line the server logs per engine switch (failoverLogLine). It used
// to say only which engines; a three-minute walk across four broken engines
// read as four identical lines, with no way to tell what each one had said or
// how long the person waited on it.
import { describe, expect, it } from "vitest";

import { FailoverGate, failoverLogLine, type FailoverTurn } from "./engine-failover.ts";

const turn = (message: string, startedAt = 1_000): Pick<FailoverTurn, "threadId" | "startedAt" | "failure"> =>
  ({ threadId: "t1", startedAt, failure: { kind: "provider_error", message } });

describe("the failover log line", () => {
  it("says how long the failed attempt ran and what the engine said", () => {
    expect(failoverLogLine(turn("upstream HTTP 404: This model has been retired."), "compat-minimax", "claude", 2, "", 43_250))
      .toBe('[omb-failover] thread=t1 provider_error: compat-minimax -> claude (attempt 2, 42250ms) "upstream HTTP 404: This model has been retired."');
    expect(failoverLogLine(turn("boom"), "kimi", "codex", 1, "room ", 1_500))
      .toBe('[omb-failover] room thread=t1 provider_error: kimi -> codex (attempt 1, 500ms) "boom"');
  });

  it("keeps the first 80 characters, on one line", () => {
    const line = failoverLogLine(turn(`first line\n\tsecond line\r\n${"x".repeat(200)}`), "a", "b", 1, "", 2_000);
    expect(line).not.toMatch(/[\r\n\t]/);
    const said = JSON.parse(line.slice(line.indexOf(') "') + 2)) as string;
    expect(said).toHaveLength(80);
    expect(said.startsWith("first line second line xxx")).toBe(true);
  });

  it("never prints a secret, even one the cut would have split", () => {
    const key = `sk-ant-api03-${"A1b2C3d4".repeat(6)}`;
    const line = failoverLogLine(turn(`401 Unauthorized for Authorization: Bearer ${key} on https://api.example.test/v1`), "a", "b", 1, "", 2_000);
    expect(line).not.toContain(key);
    expect(line).not.toContain(key.slice(0, 20));
    expect(line).toContain("401 Unauthorized");
  });

  it("times the attempt from when the gate started watching it", () => {
    let now = 5_000;
    const seen: FailoverTurn[] = [];
    const gate = new FailoverGate((failed) => { seen.push(failed); return []; }, () => now);
    gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "kimi" });
    const base = { provider: "test", providerInstanceId: "kimi", threadId: "t1", turnId: "turn-a" };
    gate.filter({ ...base, eventId: "e1", createdAt: new Date(now).toISOString(), type: "turn.started" });
    now += 61_000;
    gate.filter({ ...base, eventId: "e2", createdAt: new Date(now).toISOString(), type: "runtime.error", message: "Kimi: 500 upstream exploded" });
    gate.filter({ ...base, eventId: "e3", createdAt: new Date(now).toISOString(), type: "turn.completed", ok: false, stopReason: "error" });
    expect(seen[0]).toMatchObject({ startedAt: 5_000 });
    expect(failoverLogLine(seen[0]!, "kimi", "claude", 1, "", now)).toContain("(attempt 1, 61000ms) \"Kimi: 500 upstream exploded\"");
  });

  it("says nothing was said when the engine gave no words", () => {
    expect(failoverLogLine({ threadId: "t1", startedAt: 10, failure: { kind: "stalled", message: "" } }, "a", "b", 3, "", 5))
      .toBe('[omb-failover] thread=t1 stalled: a -> b (attempt 3, 0ms) ""');
  });
});
