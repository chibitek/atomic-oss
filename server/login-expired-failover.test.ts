import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "./contracts.ts";
import { classifyEngineFailure, mayBeReplyFailure, replyEngineFailure } from "./engine-failure.ts";
import { FailoverGate, type FailoverTurn } from "./engine-failover.ts";

const LOGIN_EXPIRED = "Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile";
let sequence = 0;
const event = (fields: Record<string, unknown>): RuntimeEvent => ({
  eventId: `login-${++sequence}`, provider: "hermesAgent", providerInstanceId: "sample-engine",
  threadId: "sample-thread", turnId: "sample-turn", createdAt: new Date().toISOString(), ...fields,
} as RuntimeEvent);
const reply = (text: string) => event({ type: "item.completed", itemType: "assistant_text", text });
const delta = (text: string) => event({ type: "content.delta", streamKind: "assistant_text", delta: text });
function setup() {
  const failures: FailoverTurn[] = [];
  const replacement = event({ type: "turn.engine_failover" });
  const gate = new FailoverGate((turn, completion) => {
    expect(completion.ok).toBe(false);
    failures.push(turn);
    return [replacement];
  });
  gate.track({ threadId: "sample-thread", botId: "sample-bot", generation: "sample-generation", instanceId: "sample-engine" });
  return { gate, failures, replacement };
}

describe("expired login delivered as a successful reply", () => {
  it("classifies the reported provider refusal, not a permanent dead key", () => {
    expect(classifyEngineFailure(LOGIN_EXPIRED)).toEqual({ kind: "auth_failed" });
    expect(replyEngineFailure(LOGIN_EXPIRED)).toEqual({ kind: "auth_failed" });
    for (let length = 1; length <= LOGIN_EXPIRED.length; length++) {
      expect(mayBeReplyFailure(LOGIN_EXPIRED.slice(0, length))).toBe(true);
    }
  });

  it.each([true, false])("silently hands over the reply when the engine reports ok=%s", (ok) => {
    const { gate, failures, replacement } = setup();
    for (const text of LOGIN_EXPIRED) expect(gate.filter(delta(text))).toEqual([]);
    expect(gate.filter(reply(LOGIN_EXPIRED))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok, stopReason: "end_turn" }))).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ failure: { kind: "auth_failed" }, partial: "" });
  });

  it.each(["interrupted", "cancelled"])("never retries a %s turn", (stopReason) => {
    const { gate, failures } = setup();
    const text = reply(LOGIN_EXPIRED);
    gate.filter(text);
    const completion = event({ type: "turn.completed", ok: false, stopReason });
    expect(gate.filter(completion)).toEqual([text, completion]);
    expect(failures).toEqual([]);
  });

  it.each([
    "Login expired is the heading shown by the application.",
    `The provider said: ${LOGIN_EXPIRED}`,
    `${LOGIN_EXPIRED}\n\nHere is how the application's sign-in flow works.`,
  ])("keeps ordinary explanations: %s", (text) => {
    expect(replyEngineFailure(text)).toBeNull();
    const { gate, failures } = setup();
    const chunk = delta(text);
    const item = reply(text);
    expect([...gate.filter(chunk), ...gate.filter(item)]).toEqual([chunk, item]);
    expect(failures).toEqual([]);
  });

  it("does not mistake tool results or a later quoted error for a provider refusal", () => {
    const { gate, failures } = setup();
    const tool = event({ type: "item.started", itemType: "tool", title: "read_file" });
    expect(gate.filter(tool)).toEqual([tool]);
    const item = reply(LOGIN_EXPIRED);
    expect(gate.filter(item)).toEqual([item]);
    const done = event({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    expect(gate.filter(done)).toEqual([done]);
    expect(failures).toEqual([]);
  });

  it("hands off a terminal MCP startup error but retains a recovered warning", () => {
    for (const ok of [false, true]) {
      const { gate, failures, replacement } = setup();
      const error = event({ type: "runtime.error", message: "The MCP server 'sample-tools' failed to initialize" });
      expect(gate.filter(error)).toEqual([]);
      const done = event({ type: "turn.completed", ok, stopReason: ok ? "end_turn" : "rpc_error" });
      expect(gate.filter(done)).toEqual(ok ? [error, done] : [replacement]);
      expect(failures).toHaveLength(ok ? 0 : 1);
    }
  });
});
