import { describe, expect, it } from "vitest";

import type { RuntimeEvent } from "./contracts.ts";
import { FailoverGate, MAX_ENGINES_WALKED, NO_ANSWER_FAILURE, continuationNote, isRequestScoped, restingLine, restingOnRoute, sameRoute, triesSpent, type FailoverTurn } from "./engine-failover.ts";

let counter = 0;
const event = (fields: Record<string, unknown>, instance = "claude"): RuntimeEvent => ({
  eventId: `ev-${++counter}`, provider: "claudeAgent", providerInstanceId: instance, threadId: "t1", createdAt: new Date().toISOString(),
  turnId: "turn-a", ...fields,
} as RuntimeEvent);

function makeGate() {
  const failures: Array<{ turn: FailoverTurn; completion: RuntimeEvent }> = [];
  const replacement = event({ type: "turn.engine_failover" });
  const gate = new FailoverGate((turn, completion) => {
    failures.push({ turn, completion });
    return [replacement];
  }, () => Date.parse("2026-09-25T15:00:00Z"));
  gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "claude" });
  return { gate, failures, replacement };
}

describe("FailoverGate", () => {
  it("releases a broken-checkpoint error without dispatching the request again", () => {
    const { gate, failures } = makeGate();
    const error = event({ type: "runtime.error", message: "Agent execution error: could not find doneCh for checkpoint" });
    gate.filter(event({ type: "turn.started" }));
    expect(gate.filter(error)).toEqual([]);
    const done = event({ type: "turn.completed", ok: false, stopReason: "invalid_checkpoint" });
    expect(gate.filter(done)).toEqual([error, done]);
    expect(failures).toEqual([]);
  });

  // Claude Code gives up on a dead network or an unreachable provider after
  // its own retries and prints "API Error: Connection error." as the reply,
  // flagged as its own message, with no runtime.error. Before: the turn ended
  // with that line as Chibi's answer ("the AI service returned an error").
  it.each([
    ["Connection error", "API Error: Connection error.", false],
    ["an overloaded provider", "API Error: 529 {\"type\":\"error\",\"error\":{\"type\":\"overloaded_error\"}}", false],
    ["a request that timed out, ended ok", "API Error: Request timed out.", true],
  ])("moves a turn whose only reply is the CLI's own error line (%s)", (_label, text, ok) => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    expect(gate.filter(event({ type: "item.completed", itemType: "assistant_text", text, synthetic: true }))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok, stopReason: ok ? "end_turn" : "api_error" }))).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toMatchObject({ message: text });
    expect(failures[0]!.completion).toMatchObject({ ok: false });
  });

  it("keeps a CLI error line that came after the model already answered", () => {
    const { gate, failures } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    gate.filter(event({ type: "item.completed", itemType: "assistant_text", text: "Here is the summary." }));
    gate.filter(event({ type: "item.completed", itemType: "assistant_text", text: "API Error: Connection error.", synthetic: true }));
    const done = event({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    expect(gate.filter(done).at(-1)).toBe(done);
    expect(failures).toHaveLength(0);
  });

  // The chat runtime (Ollama Cloud, OpenAI-compatible, Grok API, MiniMax,
  // Mistral), Muse Code and Apple Intelligence mark their "this turn failed"
  // report terminal. That used to stop failover outright, so "fetch failed"
  // (network down, provider unreachable) never moved to the next engine.
  it.each(["fetch failed", "connect ECONNREFUSED 127.0.0.1:11434", "getaddrinfo ENOTFOUND ollama.com", "Ollama Cloud HTTP 500: internal error"])(
    "moves a turn whose driver reported %s as the end of the turn", (message) => {
      const { gate, failures, replacement } = makeGate();
      gate.filter(event({ type: "turn.started" }));
      expect(gate.filter(event({ type: "runtime.error", message, terminal: true }))).toEqual([]);
      expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "error" }))).toEqual([replacement]);
      expect(failures[0]!.turn.failure).toMatchObject({ kind: "provider_error", message });
    });

  // Any failure counts: an error after a tool ran, or after part of the
  // answer streamed, moves the turn too (the next engine is told what ran
  // and what was said, so nothing is repeated).
  it("moves a turn whose terminal error came after a tool ran", () => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    gate.filter(event({ type: "item.started", itemType: "tool", title: "write_file" }));
    gate.filter(event({ type: "runtime.error", message: "fetch failed", terminal: true }));
    const done = event({ type: "turn.completed", ok: false, stopReason: "error" });
    expect(gate.filter(done)).toEqual([replacement]);
    expect(failures[0]!.turn).toMatchObject({ tools: true, failure: { kind: "provider_error", message: "fetch failed" } });
  });

  it("moves a turn that failed after part of the answer, with an unrecognised error", () => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: "Here is the first half" }));
    gate.filter(event({ type: "runtime.error", message: "socket hang up" }));
    expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "error" }))).toEqual([replacement]);
    expect(failures[0]!.turn).toMatchObject({ partial: "Here is the first half", failure: { kind: "provider_error", message: "socket hang up" } });
  });

  it("moves a turn that failed without saying why", () => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "error" }))).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toEqual({ kind: "provider_error", message: NO_ANSWER_FAILURE });
  });

  it("still ends a turn the person stopped as it ended", () => {
    const { gate, failures } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    gate.filter(event({ type: "runtime.error", message: "fetch failed" }));
    const done = event({ type: "turn.completed", ok: false, stopReason: "interrupted" });
    expect(gate.filter(done).at(-1)).toBe(done);
    expect(failures).toHaveLength(0);
  });

  it("holds a usage limit the CLI prints as a reply, and hands the failed turn over", () => {
    const { gate, failures, replacement } = makeGate();
    const started = event({ type: "turn.started" });
    expect(gate.filter(started)).toEqual([started]);
    const text = "Claude AI usage limit reached|1790370000";
    expect(gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: text, synthetic: true }))).toEqual([]);
    expect(gate.filter(event({ type: "item.completed", itemType: "assistant_text", text, synthetic: true }))).toEqual([]);
    const completion = event({ type: "turn.completed", ok: false, stopReason: "stop_sequence" });
    expect(gate.filter(completion)).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "usage_limited", resetAt: 1790370000 * 1000, message: text });
    expect(failures[0]!.completion).toBe(completion);
    expect(gate.tracked("t1")).toBeUndefined();
  });

  it("holds a classified runtime error, preferring the driver's structured code", () => {
    const { gate, failures } = makeGate();
    const error = event({ type: "runtime.error", message: "Authentication required (session/prompt)", setup: true, failure: "auth_failed" });
    expect(gate.filter(error)).toEqual([]);
    gate.filter(event({ type: "turn.completed", ok: false, stopReason: "auth_required" }));
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "auth_failed", setup: true });
  });

  // Grok, 2026-10-02 02:33 UTC: after several tool calls, a runtime.error
  // worded as a rate limit, then turn.completed. Before the fix it passed
  // straight through as an error chip and nothing failed over.
  it.each([
    ["as text", { message: "Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window — tokens (actual/limit): 1002819/1000000. Upgrade to a ..." }],
    ["with the driver's structured code", { message: "Internal error: Rate limited: API error (status 429 Too Many Requests): subscription:free-usage-exhausted: You've used all the included free usage for model grok-4.7 for now. Usage resets over a rolling 24-hour window (session/prompt)", failure: "usage_limited" }],
  ])("holds Grok's mid-turn free-usage error after tool calls %s, keeps the partial answer, and hands the turn over", (_how, fields) => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    const tool = event({ type: "item.started", itemType: "tool", title: "web_search" });
    expect(gate.filter(tool)).toEqual([tool]);
    const toolDone = event({ type: "item.completed", itemType: "tool", ok: true });
    expect(gate.filter(toolDone)).toEqual([toolDone]);
    const delta = event({ type: "content.delta", streamKind: "assistant_text", delta: "Found three sources so far" });
    expect(gate.filter(delta)).toEqual([delta]);
    const error = event({ type: "runtime.error", ...fields });
    expect(gate.filter(error)).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "rpc_error" }))).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "usage_limited", windowMs: 24 * 60 * 60_000 });
    expect(failures[0]!.turn.failure?.resetAt).toBeUndefined();
    expect(failures[0]!.turn.partial).toBe("Found three sources so far");
    expect(failures[0]!.turn.tools).toBe(true);
  });

  it("holds a short rate limit that ended the turn, and moves it the same silent way", () => {
    const { gate, failures, replacement } = makeGate();
    expect(gate.filter(event({ type: "runtime.error", message: "Some resource has been exhausted: You are sending requests too quickly." }))).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "rpc_error" }))).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "rate_limited" });
  });

  it("delivers everything it held, in order, when the turn ends any other way", () => {
    const { gate, failures } = makeGate();
    const synthetic = event({ type: "item.completed", itemType: "assistant_text", text: "API Error: 529 Overloaded", synthetic: true });
    const limit = event({ type: "runtime.error", message: "You've hit your usage limit" });
    // The CLI's own words are held until the turn's outcome is known.
    expect(gate.filter(synthetic)).toEqual([]);
    expect(gate.filter(limit)).toEqual([]);
    // Stopped by the person: never moved.
    const interrupted = event({ type: "turn.completed", ok: false, stopReason: "interrupted" });
    expect(gate.filter(interrupted)).toEqual([synthetic, limit, interrupted]);
    expect(failures).toEqual([]);
  });

  // OpenRouter's rule: any error is a reason to try the next candidate.
  // An error no pattern recognises is held and the turn moves as a
  // provider_error (a short circuit-breaker rest), never shown raw.
  it("holds an unrecognised failure and moves the turn as a provider error", () => {
    const { gate, failures, replacement } = makeGate();
    const error = event({ type: "runtime.error", message: "model not found: grok-99" });
    expect(gate.filter(error)).toEqual([]);
    const completion = event({ type: "turn.completed", ok: false, stopReason: "error" });
    expect(gate.filter(completion)).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "provider_error", message: "model not found: grok-99" });
  });

  it("hands back a warning it held when the turn still ends well", () => {
    const { gate, failures } = makeGate();
    const warning = event({ type: "runtime.error", message: "MCP server sample-tools failed to start" });
    expect(gate.filter(warning)).toEqual([]);
    const completion = event({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    expect(gate.filter(completion)).toEqual([warning, completion]);
    expect(failures).toEqual([]);
  });

  // 2026-10-19, Chibi resuming after Executive Assistant's results: Codex
  // failed over to OpenCode, whose key had expired. OpenCode answered with a
  // JSON-RPC internal error carrying the provider's words; nothing matched,
  // the raw error reached the chat and the turn died with no failover.
  it("moves a turn whose OpenCode key expired, as a dead credential, without showing the error", () => {
    const { gate, failures, replacement } = makeGate();
    gate.filter(event({ type: "turn.started" }));
    const error = event({ type: "runtime.error", message: "Internal error: This API key has expired. Create a new API key in OpenCode Console and replace it in your client or secret store. Signing in again will not renew this key. (session/prompt, service: session, APIError)", setup: true, failure: "auth_failed" });
    expect(gate.filter(error)).toEqual([]);
    expect(gate.filter(event({ type: "turn.completed", ok: false, stopReason: "auth_required" }))).toEqual([replacement]);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "auth_failed", permanent: true, setup: true });
  });

  it("reads a dead key from the words alone when the driver gave no code", () => {
    const { gate, failures } = makeGate();
    gate.filter(event({ type: "runtime.error", message: "Internal error: This API key has expired. (session/prompt, service: session, APIError)" }));
    gate.filter(event({ type: "turn.completed", ok: false, stopReason: "rpc_error" }));
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "auth_failed", permanent: true });
  });

  it("never moves a turn the person cancelled", () => {
    const { gate, failures } = makeGate();
    const error = event({ type: "runtime.error", message: "boom" });
    gate.filter(error);
    const completion = event({ type: "turn.completed", ok: false, stopReason: "cancelled" });
    expect(gate.filter(completion)).toEqual([error, completion]);
    expect(failures).toEqual([]);
  });

  it("reads a limit from the stop reason alone, and keeps the answer in progress", () => {
    const { gate, failures } = makeGate();
    gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: "done: " }));
    gate.filter(event({ type: "item.completed", itemType: "assistant_text", text: "done: " }));
    gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: "half " }));
    gate.filter(event({ type: "content.delta", streamKind: "assistant_text", delta: "an answer" }));
    gate.filter(event({ type: "turn.completed", ok: false, stopReason: "You exceeded your current quota" }));
    expect(failures[0]!.turn).toMatchObject({ partial: "half an answer", failure: { kind: "usage_limited" } });
  });

  it("ignores other engines, other threads and untracked attempts", () => {
    const { gate } = makeGate();
    const other = event({ type: "runtime.error", message: "usage limit reached" }, "codex");
    expect(gate.filter(other)).toEqual([other]);
    const elsewhere = { ...event({ type: "runtime.error", message: "usage limit reached" }), threadId: "t2" } as RuntimeEvent;
    expect(gate.filter(elsewhere)).toEqual([elsewhere]);
    expect(gate.untrack("t1", "other-generation")).toEqual([]);
    expect(gate.tracked("t1")).toBeDefined();
    gate.untrack("t1");
    const late = event({ type: "runtime.error", message: "usage limit reached" });
    expect(gate.filter(late)).toEqual([late]);
  });
});

describe("FailoverGate and a billing error delivered as the reply", () => {
  const HERMES_402 = "Billing or credits exhausted: HTTP 402: You need positive balance to do inference. Please add balance manually or setup top-up\n\n" +
    "Deepinfra reported that billing, credits, or account entitlement is exhausted for XiaomiMiMo/MiMo-V2.6-Pro. Add credits or update billing with that " +
    "provider, then retry. You can switch providers temporarily with /model <model> --provider <provider>.";
  const hermes = (fields: Record<string, unknown>) => event(fields, "hermes");
  const gateOnHermes = () => {
    const failures: Array<{ turn: FailoverTurn; completion: RuntimeEvent }> = [];
    const replacement = hermes({ type: "turn.engine_failover" });
    const gate = new FailoverGate((turn, completion) => {
      failures.push({ turn, completion });
      return [replacement];
    }, () => Date.parse("2026-09-30T20:04:00Z"));
    gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "hermes" });
    return { gate, failures, replacement };
  };

  it("holds the Hermes 402 reply, however it streams, and fails the turn it ended ok", () => {
    const { gate, failures, replacement } = gateOnHermes();
    gate.filter(hermes({ type: "turn.started" }));
    // Streamed in pieces, as ordinary (not synthetic) assistant text.
    for (const delta of [HERMES_402.slice(0, 7), HERMES_402.slice(7, 40), HERMES_402.slice(40)]) {
      expect(gate.filter(hermes({ type: "content.delta", streamKind: "assistant_text", delta }))).toEqual([]);
    }
    expect(gate.filter(hermes({ type: "item.completed", itemType: "assistant_text", text: HERMES_402 }))).toEqual([]);
    const completion = hermes({ type: "turn.completed", ok: true, stopReason: null });
    expect(gate.filter(completion)).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "usage_limited", message: HERMES_402 });
    expect(failures[0]!.turn.partial).toBe("");
    expect(failures[0]!.completion).toMatchObject({ type: "turn.completed", ok: false, stopReason: "usage_limited" });
  });

  it("releases a reply that only started like one, in order, as soon as it cannot be one", () => {
    const { gate, failures } = gateOnHermes();
    const first = hermes({ type: "content.delta", streamKind: "assistant_text", delta: "Bil" });
    const second = hermes({ type: "content.delta", streamKind: "assistant_text", delta: "l Gates founded Microsoft." });
    expect(gate.filter(first)).toEqual([]);
    expect(gate.filter(second)).toEqual([first, second]);
    const completed = hermes({ type: "item.completed", itemType: "assistant_text", text: "Bill Gates founded Microsoft." });
    expect(gate.filter(completed)).toEqual([completed]);
    const done = hermes({ type: "turn.completed", ok: true, stopReason: null });
    expect(gate.filter(done)).toEqual([done]);
    expect(failures).toEqual([]);
  });

  it("delivers a research answer about a 402 whole, when the turn completes", () => {
    const { gate, failures } = gateOnHermes();
    const text = "HTTP 402: Payment Required, reserved for future use.";
    const delta = hermes({ type: "content.delta", streamKind: "assistant_text", delta: text });
    expect(gate.filter(delta)).toEqual([]);
    const completed = hermes({ type: "item.completed", itemType: "assistant_text", text });
    expect(gate.filter(completed)).toEqual([delta, completed]);
    expect(failures).toEqual([]);
  });

  it("never reads the billing shape after a tool ran or text was said", () => {
    const { gate, failures } = gateOnHermes();
    const tool = hermes({ type: "item.started", itemType: "tool", itemId: "t" });
    expect(gate.filter(tool)).toEqual([tool]);
    const delta = hermes({ type: "content.delta", streamKind: "assistant_text", delta: HERMES_402 });
    expect(gate.filter(delta)).toEqual([delta]);
    const completed = hermes({ type: "item.completed", itemType: "assistant_text", text: HERMES_402 });
    expect(gate.filter(completed)).toEqual([completed]);
    const done = hermes({ type: "turn.completed", ok: true, stopReason: null });
    expect(gate.filter(done)).toEqual([done]);
    expect(failures).toEqual([]);
  });

  it("gives the reply back when the person stops the turn", () => {
    const { gate, failures } = gateOnHermes();
    const completed = hermes({ type: "item.completed", itemType: "assistant_text", text: HERMES_402 });
    gate.filter(completed);
    const interrupted = hermes({ type: "turn.completed", ok: false, stopReason: "interrupted" });
    expect(gate.filter(interrupted)).toEqual([completed, interrupted]);
    expect(failures).toEqual([]);
  });
});

describe("isRequestScoped", () => {
  const failed = (message: string) => ({ kind: "provider_error" as const, message });
  it("reads every provider's context overflow, and nothing else", () => {
    for (const text of [
      "prompt is too long: 210000 tokens > 200000 maximum", // Anthropic
      "This model's maximum context length is 128000 tokens. However, your messages resulted in 130000 tokens.", // OpenAI
      "Error code: 400 - {'error': {'code': 'context_length_exceeded'}}",
      "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).", // Gemini
    ]) expect(isRequestScoped(failed(text)), text).toBe(true);
    expect(isRequestScoped(failed(NO_ANSWER_FAILURE), "model_context_window_exceeded")).toBe(true); // Codex stop reason
    for (const text of [NO_ANSWER_FAILURE, "Internal error: Bad Request (session/prompt, service: session, APIError)", "The context window is a useful idea to explain."]) {
      expect(isRequestScoped(failed(text), "error"), text).toBe(false);
    }
    // Only an unrecognised failure: a usage limit that mentions a long prompt still rests.
    expect(isRequestScoped({ kind: "usage_limited", message: "prompt is too long" })).toBe(false);
    expect(isRequestScoped(undefined, "model_context_window_exceeded")).toBe(false);
  });
});

describe("continuationNote", () => {
  it("is empty when nothing happened before the switch", () => {
    expect(continuationNote([], [])).toBe("");
    expect(continuationNote(["  "], [])).toBe("");
  });

  it("tells the next engine what the person saw and which actions already ran", () => {
    const note = continuationNote(["First half."], ["Bash", "Bash", "Read"]);
    expect(note).toContain('"""\nFirst half.\n"""');
    expect(note).toContain("do not run them again: Bash, Read.");
    expect(note).toContain("Continue from where it stopped");
    expect(note).not.toMatch(/—/);
  });

  it("never says a refused action ran", () => {
    const note = continuationNote([], ["Read", "Bash", "Bash"], ["Bash", "Bash"]);
    expect(note).toContain("do not run them again: Read.");
    expect(note).toContain("refused and did not run, so do not try them again or work around the refusal: Bash.");
  });
});

describe("restingLine", () => {
  const time = (at: number) => `T${at}`;
  it("names one resting engine", () => {
    expect(restingLine([{ label: "Claude", until: 5 }], time))
      .toBe("Claude is resting until T5, and no other engine at the same level is free, so this turn stopped.");
  });

  it("names an expired key in plain words and says where to replace it", () => {
    expect(restingLine([{ label: "OpenCode", until: 5, needsSignIn: true, keyExpired: true }], time))
      .toBe("OpenCode's API key has expired, and no other engine at the same level is free, so this turn stopped. Fix it in Settings > AI & accounts.");
  });

  it("names every resting engine once, and the ones that need sign-in", () => {
    expect(restingLine([{ label: "Claude", until: 5 }, { label: "Grok", until: 9, needsSignIn: true }, { label: "Claude", until: 5 }], time))
      .toBe("Every engine this bot can use is resting, so this turn stopped: Claude is resting until T5, Grok needs sign-in. Fix it in Settings > AI & accounts.");
    expect(restingLine([], time)).toBe("No engine is available for this turn, so it stopped.");
  });

  it("names the engines that cannot work on the turn's computer, with the resting ones", () => {
    expect(restingLine([{ label: "Kimi", until: 5, needsSignIn: true }], time, { place: "this computer", engines: ["Kimi", "Ollama Cloud"] }))
      .toBe("No engine that can work on this computer is free, so this turn stopped: Kimi needs sign-in; Ollama Cloud can't control this computer. Fix it in Settings > AI & accounts.");
    // Nothing passed over for the computer: the usual line.
    expect(restingLine([{ label: "Claude", until: 5 }], time, { place: "this computer", engines: [] }))
      .toBe("Claude is resting until T5, and no other engine at the same level is free, so this turn stopped.");
  });

  it("names the engines that could work on the computer but are signed out or unavailable (2026-11-10)", () => {
    // The line once named only resting engines and the ones that cannot
    // control the computer, so Codex signed out vanished from it.
    expect(restingLine([{ label: "Claude", until: 5 }], time,
      { place: "this computer", engines: ["Ollama Cloud"], signedOut: ["Codex", "Claude"], unavailable: ["Pi"] }))
      .toBe("No engine that can work on this computer is free, so this turn stopped: Claude is resting until T5; Codex needs sign-in; Pi is unavailable; Ollama Cloud can't control this computer. Fix it in Settings > AI & accounts.");
    // Only a signed-out engine passed over: still the computer line, with the hint.
    expect(restingLine([{ label: "Claude", until: 5 }], time, { place: "this computer", engines: [], signedOut: ["Codex"] }))
      .toBe("No engine that can work on this computer is free, so this turn stopped: Claude is resting until T5; Codex needs sign-in. Fix it in Settings > AI & accounts.");
    // "Unavailable" can be a refresh in flight: named, with no setting to send the person to.
    expect(restingLine([], time, { place: "this computer", engines: [], unavailable: ["Pi"] }))
      .toBe("No engine that can work on this computer is free, so this turn stopped: Pi is unavailable.");
    // At the walk's guard the capped line stays, and still names them.
    expect(restingLine([{ label: "Claude", until: 5 }], time, { place: "this computer", engines: [], signedOut: ["Codex"], unavailable: ["Pi"] }, { capped: true }))
      .toBe(`This turn stopped after ${MAX_ENGINES_WALKED} engines failed: Claude is resting until T5, Codex needs sign-in, Pi is unavailable. Fix it in Settings > AI & accounts.`);
    expect(restingLine([{ label: "Claude", until: 5 }], time, { place: "this computer", engines: ["Ollama Cloud"], signedOut: ["Codex"] }, { capped: true }))
      .toBe("No engine that can work on this computer is free, so this turn stopped: Claude is resting until T5; Codex needs sign-in; Ollama Cloud can't control this computer. Fix it in Settings > AI & accounts.");
  });

  it("says which engines are not responding, and never names a setting", () => {
    expect(restingLine([{ label: "Hermes", until: 5, notResponding: true }], time))
      .toBe("Hermes is not responding, and no other engine at the same level is free, so this turn stopped.");
    expect(restingLine([{ label: "Hermes", until: 5, notResponding: true }, { label: "Claude", until: 9 }], time))
      .toBe("Every engine this bot can use is resting, so this turn stopped: Hermes is not responding, Claude is resting until T9.");
  });
});

describe("twin engines (sameRoute)", () => {
  const engine = (instanceId: string, driverKind: string, email?: string) => ({ instanceId, driverKind, snapshot: email ? { account: { email } } : {} });
  const open = engine("opencodeGo", "opencodeGo");
  const go = engine("opencodeGo-2", "opencodeGo");
  const dead = "openrouter/anthropic/claude-fable-5.1";

  it("pairs instances of one engine on one account, never two logins", () => {
    expect(sameRoute(open, go)).toBe(true);
    expect(sameRoute(open, open)).toBe(false);
    expect(sameRoute(open, engine("cursor", "cursor"))).toBe(false);
    expect(sameRoute(engine("claude", "claudeAgent", "a@x.test"), engine("claude-2", "claudeAgent", "b@x.test"))).toBe(false);
  });

  it("rests a twin for the model that failed on the other, and only that model", () => {
    // 2026-11-05: OpenRouter's dead key failed on one OpenCode instance and
    // the turn moved to the other, same key, same model, and failed again.
    const rests = new Map([["opencodeGo", { model: dead }]]);
    const restOf = (entry: { instanceId: string }) => rests.get(entry.instanceId);
    expect(restingOnRoute(go, dead, [open, go], restOf)).toBe(true);
    expect(restingOnRoute(go, "opencode-go/kimi-k3", [open, go], restOf)).toBe(false);
    const claudeA = engine("claude", "claudeAgent", "a@x.test");
    const claudeB = engine("claude-2", "claudeAgent", "b@x.test");
    const limited = (entry: { instanceId: string }) => (entry.instanceId === "claude" ? { model: "claude-sonnet-5" } : undefined);
    expect(restingOnRoute(claudeB, "claude-sonnet-5", [claudeA, claudeB], limited)).toBe(false);
  });
});

describe("triesSpent", () => {
  it("lets a turn keep moving past two failed engines", () => {
    // Erick, 2026-11-22: "If it fails for any reason, just go to the next one." Every hard stop of the two days before read
    // "This turn stopped after two engines failed" while a dozen engines were ready.
    expect(triesSpent(["claude"])).toBe(false);
    expect(triesSpent(["claude", "codex"])).toBe(false);
    expect(triesSpent(new Set(["claude", "codex", "hermes", "kimi", "gemini", "opencodeGo"]))).toBe(false);
  });

  it("still ends a turn that walked as many engines as the longest ladder holds", () => {
    const many = Array.from({ length: MAX_ENGINES_WALKED }, (_, index) => `dead-${index}`);
    expect(triesSpent(many)).toBe(true);
    expect(triesSpent(many.slice(1))).toBe(false);
  });
});


// 2026-12-16: Erick still saw "Usage Limit Reached / You have reached your
// current quota for this period. Your limit will reset in 5 days, 12 hours."
// as the answer. The 2026-10-26 fix only read it as a failure while nothing
// had been said and no tool had run, and only when it opened with the bare
// words; a subscription that runs out mid-turn, or one that sets the head in
// markdown, still delivered it and the bot stopped instead of falling back.
describe("FailoverGate and the quota page delivered as the reply", () => {
  const QUOTA = "Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours.";
  const NOW = Date.parse("2026-12-16T20:38:00Z");
  const setup = () => {
    const failures: Array<{ turn: FailoverTurn; completion: RuntimeEvent }> = [];
    const replacement = event({ type: "turn.engine_failover" }, "sub");
    const gate = new FailoverGate((turn, completion) => {
      failures.push({ turn, completion });
      return [replacement];
    }, () => NOW);
    gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "sub" });
    return { gate, failures, replacement };
  };
  const sub = (fields: Record<string, unknown>) => event(fields, "sub");
  const stream = (gate: FailoverGate, text: string) => {
    for (const delta of [text.slice(0, 5), text.slice(5, 30), text.slice(30)]) {
      expect(gate.filter(sub({ type: "content.delta", streamKind: "assistant_text", delta }))).toEqual([]);
    }
    expect(gate.filter(sub({ type: "item.completed", itemType: "assistant_text", text }))).toEqual([]);
  };
  const expectMoved = (gate: FailoverGate, failures: Array<{ turn: FailoverTurn; completion: RuntimeEvent }>, replacement: RuntimeEvent) => {
    expect(gate.filter(sub({ type: "turn.completed", ok: true, stopReason: null }))).toEqual([replacement]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.turn.failure).toMatchObject({ kind: "usage_limited", resetAt: NOW + (5 * 24 + 12) * 3_600_000 });
    expect(failures[0]!.completion).toMatchObject({ ok: false, stopReason: "usage_limited" });
  };

  it("moves the turn when the quota page is the whole reply", () => {
    const { gate, failures, replacement } = setup();
    gate.filter(sub({ type: "turn.started" }));
    stream(gate, QUOTA);
    expectMoved(gate, failures, replacement);
  });

  it("moves the turn when the quota page comes after a tool ran", () => {
    const { gate, failures, replacement } = setup();
    const tool = sub({ type: "item.started", itemType: "tool", itemId: "x" });
    expect(gate.filter(tool)).toEqual([tool]);
    stream(gate, QUOTA);
    expectMoved(gate, failures, replacement);
  });

  it("moves the turn when the quota page comes after text the person already saw", () => {
    const { gate, failures, replacement } = setup();
    const said = sub({ type: "content.delta", streamKind: "assistant_text", delta: "Let me check that for you." });
    expect(gate.filter(said)).toEqual([said]);
    const saidDone = sub({ type: "item.completed", itemType: "assistant_text", text: "Let me check that for you." });
    expect(gate.filter(saidDone)).toEqual([saidDone]);
    stream(gate, QUOTA);
    expectMoved(gate, failures, replacement);
    expect(failures[0]!.turn.partial).toBe("");
  });

  it.each([
    ["bold", "**Usage Limit Reached**\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours."],
    ["a heading with an emoji", "## ⚠️ Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours."],
  ])("moves the turn when the quota page head is set in %s", (_label, text) => {
    const { gate, failures, replacement } = setup();
    stream(gate, text);
    expectMoved(gate, failures, replacement);
  });

  it("delivers an answer that merely opens with the words after a tool ran", () => {
    const { gate, failures } = setup();
    const tool = sub({ type: "item.started", itemType: "tool", itemId: "x" });
    gate.filter(tool);
    const text = "Usage limit reached is the message Codex shows; here is how Atomic handles it.";
    const delta = sub({ type: "content.delta", streamKind: "assistant_text", delta: text });
    expect(gate.filter(delta)).toEqual([]);
    const completed = sub({ type: "item.completed", itemType: "assistant_text", text });
    expect(gate.filter(completed)).toEqual([delta, completed]);
    const done = sub({ type: "turn.completed", ok: true, stopReason: "end_turn" });
    expect(gate.filter(done)).toEqual([done]);
    expect(failures).toEqual([]);
  });
});


describe("mid-turn payment wall and leading whitespace refusals", () => {
  it("moves the turn when 'Add a payment method to continue' arrives after leading newlines", () => {
    const failures: FailoverTurn[] = [];
    const gate = new FailoverGate((turn) => { failures.push(turn); return []; });
    gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "cursor" });
    const ws = { eventId: "e1", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "content.delta" as const, streamKind: "assistant_text" as const, delta: "\n\n" };
    const body = { ...ws, eventId: "e2", delta: "Add a payment method to continue" };
    const item = { eventId: "e3", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "item.completed" as const, itemType: "assistant_text" as const, text: "\n\nAdd a payment method to continue" };
    const done = { eventId: "e4", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "turn.completed" as const, ok: true, stopReason: null };
    expect(gate.filter(ws)).toEqual([]);
    expect(gate.filter(body)).toEqual([]);
    expect(gate.filter(item)).toEqual([]);
    expect(gate.filter(done)).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.failure?.kind).toBe("usage_limited");
  });

  it("moves the turn when 'Add a payment method to continue' arrives mid-turn after tool calls", () => {
    const failures: FailoverTurn[] = [];
    const gate = new FailoverGate((turn) => { failures.push(turn); return []; });
    gate.track({ threadId: "t1", botId: "b1", generation: "g1", instanceId: "cursor" });
    const tool = { eventId: "e0", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "item.started" as const, itemType: "tool" as const, itemId: "tool-1" };
    const delta = { eventId: "e1", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "content.delta" as const, streamKind: "assistant_text" as const, delta: "Add a payment method to continue" };
    const item = { eventId: "e2", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "item.completed" as const, itemType: "assistant_text" as const, text: "\n\nAdd a payment method to continue" };
    const done = { eventId: "e3", createdAt: "2026-12-23T00:00:00Z", threadId: "t1", turnId: "tu1", provider: "cursorAgent", providerInstanceId: "cursor", type: "turn.completed" as const, ok: true, stopReason: null };
    expect(gate.filter(tool)).toEqual([tool]);
    expect(gate.filter(delta)).toEqual([]);
    expect(gate.filter(item)).toEqual([]);
    expect(gate.filter(done)).toEqual([]);
    expect(failures).toHaveLength(1);
    expect(failures[0]!.failure?.kind).toBe("usage_limited");
  });
});
