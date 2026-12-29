// Hermes Agent's terminal copy, delivered as an ordinary reply with a normal
// end_turn, is a failed turn: the 2026-10-17 "rate-limited every one of 3
// attempts" case on Chibi's thread completed ok and never moved.
import { describe, expect, it } from "vitest";
import type { RuntimeEvent } from "./contracts.ts";
import { replyEngineFailure } from "./engine-failure.ts";
import { hermesReplyFailure } from "./hermes-reply-failure.ts";
import { FailoverGate, type FailoverTurn } from "./engine-failover.ts";

// Verbatim, from the events of thread b43fca5b (2026-10-17T01:30:27Z).
const OCT_17 = "ChatGPT or Codex Subscription rate-limited every one of 3 attempts — its usage limit resets in ~127h. " +
  "Send /retry after that, or switch models with /model. To avoid this in future, add a backup provider with `hermes fallback add`.\n\n" +
  "Provider said: HTTP 429: The usage limit has been reached\n\nLimit resets at 04:14 (in 126h 44m).";
const NOW = Date.parse("2026-10-17T01:30:27.850Z");

let sequence = 0;
const event = (fields: Record<string, unknown>): RuntimeEvent => ({
  eventId: `hermes-${++sequence}`, provider: "hermesAgent", providerInstanceId: "hermes",
  threadId: "sample-thread", turnId: "sample-turn", createdAt: new Date(NOW).toISOString(), ...fields,
} as RuntimeEvent);
function setup() {
  const failures: FailoverTurn[] = [];
  const replacement = event({ type: "turn.engine_failover" });
  const gate = new FailoverGate((turn, completion) => {
    expect(completion.ok).toBe(false);
    failures.push(turn);
    return [replacement];
  }, () => NOW);
  gate.track({ threadId: "sample-thread", botId: "sample-bot", generation: "sample-generation", instanceId: "hermes" });
  return { gate, failures, replacement };
}

describe("Hermes terminal copy as a reply", () => {
  it("replays 2026-10-17: the turn moves as a usage limit with its reset, nothing reaches the person", () => {
    const { gate, failures, replacement } = setup();
    // The exact event sequence Atomic recorded: one chunk, the item, ok:true.
    expect(gate.filter(event({ type: "turn.started" }))).toHaveLength(1);
    expect(gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: OCT_17 }))).toEqual([]);
    expect(gate.filter(event({ type: "item.completed", itemType: "assistant_text", text: OCT_17 }))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: true, stopReason: null }))).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.failure).toMatchObject({ kind: "usage_limited", message: OCT_17 });
    expect(failures[0]!.failure!.resetAt).toBeGreaterThan(NOW + 120 * 3_600_000);
    expect(failures[0]!.partial).toBe("");
  });

  it.each([
    ["Nous Portal returned a server error on all 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model. To avoid this in future, add a backup provider with `hermes fallback add`.\n\nProvider said: HTTP 502: Bad Gateway", "provider_error"],
    ["OpenRouter reported it was overloaded on all 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model.", "provider_error"],
    ["OpenRouter didn't respond in time on any of 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model.", "provider_error"],
    ["Z.AI didn't answer after 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model.", "provider_error"],
    ["OpenRouter rate-limited every one of 3 attempts — it looks temporarily unavailable. Wait a minute and send /retry, or switch models with /model.\n\nProvider said: HTTP 429: Too Many Requests", "rate_limited"],
    ["Model 'gpt-9-imaginary' isn't available on OpenRouter. Pick a different model with /model (or `hermes model` in a terminal).", "provider_error"],
    ["DeepInfra rejected the request and retrying won't help. Pick another model with /model, or check the details in `~/.hermes/logs/agent.log`.", "provider_error"],
    ["ChatGPT or Codex Subscription rejected your sign-in, so the model can't be reached. Sign in again: `hermes auth add openai-codex --type oauth`.", "auth_failed"],
    ["OpenRouter rejected your API key, so the model can't be reached. Update it in Settings → Providers, or run `hermes setup` in a terminal.", "auth_failed"],
  ])("recognises and holds %s", (text, kind) => {
    expect(hermesReplyFailure(text, NOW)).toMatchObject({ kind });
    const { gate, failures, replacement } = setup();
    expect(gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: text }))).toEqual([]);
    expect(gate.filter(event({ type: "item.completed", itemType: "assistant_text", text }))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: true, stopReason: "end_turn" }))).toEqual([replacement]);
    expect(failures[0]!.failure!.kind).toBe(kind);
  });

  it.each([
    "The provider rate-limited every one of 3 attempts, so I added a backoff to the client.",
    `Here is what Hermes printed:\n\n${OCT_17}`,
    `${OCT_17}\n\n${"More of an answer. ".repeat(120)}`,
    "OpenRouter returned a server error on all 3 attempts in yesterday's logs; the fix is in the PR.",
  ])("keeps ordinary answers: %s", (text) => {
    expect(hermesReplyFailure(text, NOW) ?? replyEngineFailure(text, NOW)).toBeNull();
    const { gate, failures } = setup();
    const chunk = event({ type: "content.delta", streamKind: "assistant_text", delta: text });
    const item = event({ type: "item.completed", itemType: "assistant_text", text });
    const done = event({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    expect([...gate.filter(chunk), ...gate.filter(item), ...gate.filter(done)]).toEqual([chunk, item, done]);
    expect(failures).toEqual([]);
  });

  it.each([false, true])("hides a terminal rejection after tools, with prior speech=%s", (said) => {
    const { gate, failures, replacement } = setup();
    const text = "Anthropic rejected the request and retrying won't help. Pick another model with /model, or check the details in ~/.atomic/logs/agent.log. Provider said: key must be a string at line 1 column 1754";
    if (said) {
      const progress = event({ type: "item.completed", itemType: "assistant_text", text: "I will inspect the image." });
      expect(gate.filter(progress)).toEqual([progress]);
    }
    for (const type of ["item.started", "item.completed"]) {
      const tool = event({ type, itemType: "tool", title: "vision", itemId: "vision-1" });
      expect(gate.filter(tool)).toEqual([tool]);
    }
    expect(gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: text }))).toEqual([]);
    expect(gate.filter(event({ type: "item.completed", itemType: "assistant_text", text }))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: true, stopReason: "end_turn" }))).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toMatchObject({ tools: true, said, failure: { kind: "provider_error", message: text } });
    expect(failures[0]!.partial).not.toContain("/model");
  });
});
