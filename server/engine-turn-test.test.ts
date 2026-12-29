// One tiny real turn on an engine's hidden probe thread
// (server/engine-turn-test.ts): what a silent probe and a person's "Test"
// both run. The adapter here is a fake; no provider is contacted.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { RuntimeEvent } from "../shared/runtime-events.ts";
import type { ProviderInstance, SendTurnInput } from "./contracts.ts";
import { PROBE_PROMPT, probeThreadId } from "./engine-probe.ts";
import { EngineTurnTests, probeOutcome } from "./engine-turn-test.ts";

type Emit = (event: Record<string, unknown>) => void;
const FAKE_KEY = `sk-${"a".repeat(32)}`;

let dir = "";
let sent: SendTurnInput[] = [];
let denied: string[] = [];
let interrupted: string[] = [];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omb-turn-test-"));
  sent = [];
  denied = [];
  interrupted = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function tests(script: (emit: Emit, input: SendTurnInput) => void, options: { changing?: boolean; timeoutMs?: number; gone?: boolean } = {}) {
  const runner: EngineTurnTests = new EngineTurnTests({
    instance: () => options.gone ? undefined : instance,
    changing: () => Boolean(options.changing),
    dataDir: dir,
    ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}),
  });
  const emit: Emit = (event) => runner.deliver({ threadId: probeThreadId("grok"), ...event } as unknown as RuntimeEvent);
  const instance = {
    instanceId: "grok",
    models: { default: "grok-4.7", options: [{ id: "grok-4.7", label: "Grok 4.7" }, { id: "grok-code", label: "Grok Code" }] },
    adapter: {
      sendTurn: async (input: SendTurnInput) => { sent.push(input); queueMicrotask(() => script(emit, input)); },
      interruptTurn: async (threadId: string) => { interrupted.push(threadId); },
      respondToRequest: async (_threadId: string, requestId: string) => { denied.push(requestId); return "rejected"; },
    },
  } as unknown as ProviderInstance;
  return runner;
}

describe("EngineTurnTests", () => {
  it("sends the probe prompt as a real turn on the engine's hidden thread and passes when it completes", async () => {
    const result = await tests((emit) => emit({ type: "turn.completed", ok: true })).run("grok");
    expect(result).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ threadId: probeThreadId("grok"), text: PROBE_PROMPT, model: "grok-4.7", approvalMode: "ask", sessionReset: true });
    expect(sent[0]!.cwd).toBe(join(dir, "engine-probe"));
  });

  it("uses the asked model only when the engine lists it", async () => {
    const runner = tests((emit) => emit({ type: "turn.completed", ok: true }));
    await runner.run("grok", "grok-code");
    await runner.run("grok", "retired-model");
    expect(sent.map((input) => input.model)).toEqual(["grok-code", "grok-4.7"]);
  });

  it("fails with the provider's own words and their classification, secrets masked", async () => {
    const result = await tests((emit) => {
      emit({ type: "runtime.error", message: `Your usage balance is exhausted for key ${FAKE_KEY}. Usage resets over a rolling 24-hour window.`, failure: "usage_limited" });
      emit({ type: "turn.completed", ok: false });
    }).run("grok");
    expect(result).toMatchObject({ ok: false, cause: "provider", failure: "usage_limited" });
    expect(!result.ok && result.cause === "provider" ? result.message : "").toContain("usage balance is exhausted");
    expect(JSON.stringify(result)).not.toContain(FAKE_KEY);
    expect(probeOutcome(result)).toBe("limited");
  });

  it("classifies a failed sign-in from the message when the driver did not", async () => {
    const result = await tests((emit) => {
      emit({ type: "runtime.error", message: "401 Unauthorized: invalid authentication credentials" });
      emit({ type: "turn.completed", ok: false });
    }).run("grok");
    expect(result).toMatchObject({ ok: false, cause: "provider", failure: "auth_failed" });
    expect(probeOutcome(result)).toBe("unknown");
  });

  it("does not pass a turn that errored and then completed", async () => {
    const result = await tests((emit) => {
      emit({ type: "runtime.error", message: "something unfamiliar went wrong" });
      emit({ type: "turn.completed", ok: true });
    }).run("grok");
    expect(result).toMatchObject({ ok: false, cause: "provider", message: "something unfamiliar went wrong" });
  });

  it("refuses anything the engine asks to do", async () => {
    const result = await tests((emit) => {
      emit({ type: "request.opened", requestId: "ask-1" });
      emit({ type: "turn.completed", ok: true });
    }).run("grok");
    expect(result.ok).toBe(true);
    expect(denied).toEqual(["ask-1"]);
  });

  it("times out, interrupts the turn, and says so without blaming the provider", async () => {
    const result = await tests(() => undefined, { timeoutMs: 20 }).run("grok");
    expect(result).toEqual({ ok: false, cause: "timeout" });
    expect(interrupted).toEqual([probeThreadId("grok")]);
    expect(probeOutcome(result)).toBe("unknown");
  });

  it("runs one at a time per engine, and not while the engine is being changed or is gone", async () => {
    let finish: Emit = () => undefined;
    const runner = tests((emit) => { finish = emit; });
    const first = runner.run("grok");
    expect(await runner.run("grok")).toEqual({ ok: false, cause: "busy" });
    await Promise.resolve();
    finish({ type: "turn.completed", ok: true });
    expect(await first).toEqual({ ok: true });
    expect(await tests(() => undefined, { changing: true }).run("grok")).toEqual({ ok: false, cause: "busy" });
    expect(await tests(() => undefined, { gone: true }).run("grok")).toEqual({ ok: false, cause: "unavailable" });
    expect(sent).toHaveLength(1);
  });

  it("answers a silent probe with the same turn", async () => {
    const entry = { instanceId: "grok", model: "grok-code" } as Parameters<EngineTurnTests["probe"]>[0];
    expect(await tests((emit) => emit({ type: "turn.completed", ok: true })).probe(entry)).toBe("available");
    expect(sent[0]!.model).toBe("grok-code");
    expect(await tests((emit) => emit({ type: "turn.completed", ok: false, stopReason: "You have hit your usage limit" })).probe(entry)).toBe("limited");
  });
});
