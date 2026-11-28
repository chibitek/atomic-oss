// Atomic Engine, two faults seen on 2026-11-22:
//  - a cold engine restored a saved session with session/load, was then told
//    session/set_model for a local model, and posted the prompt to
//    api.anthropic.com. A local-model turn on a cold child now opens a fresh
//    session rebuilt from Atomic's own transcript, and never loads one;
//  - Atomic stopped the engine after 180 s of silence, the moment the engine
//    itself would have moved to its next account. It now waits 600 s.
import { chmodSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ensureDirs } from "../../config.ts";
import type { ProviderInstance, RuntimeEvent, SendTurnInput } from "../../contracts.ts";
import { removeTempDir } from "../../testing/cleanup.ts";
import { recordEvents, type EventRecorder } from "../../testing/events.ts";
import { AtomicEngineDriver, CustomAcpDriver } from "./custom.ts";

const FAKE_CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "testing", "fake-acp-cli.ts");
const LOCAL_MODEL = "ollama::qwen3:8b";

describe("Atomic Engine sessions (fake CLI)", () => {
  let scratch: string;
  let instance: ProviderInstance;
  let recorder: EventRecorder;

  const create = async (driver = CustomAcpDriver, environment: Record<string, string> = {}) => {
    instance = await driver.create({
      instanceId: "engine-session-test", displayName: "Engine session", enabled: true,
      environment: { HOME: scratch, FAKE_ACP_DUMP: join(scratch, "dump.json"), FAKE_ACP_DUMP_PROMPT: "1", FAKE_ACP_RPC_DUMP: join(scratch, "rpc.json"), ...environment },
      config: { cli: FAKE_CLI, fullAuto: false },
    });
    recorder = recordEvents(instance.adapter);
  };
  const turn = async (input: Omit<SendTurnInput, "threadId">) => {
    const { turnId } = await instance.adapter.sendTurn({ threadId: "t-engine-session", ...input });
    return recorder.until((e) => e.type === "turn.completed" && e.turnId === turnId);
  };
  // the requests the fake received, without its own "<method>.result" marks
  const methods = () => (JSON.parse(readFileSync(join(scratch, "rpc.json"), "utf8")) as string[]).filter((method) => !method.endsWith(".result"));
  const agents = (token: string) => ({ agents: { command: "node", args: ["agents.mjs"], env: { TOKEN: token } } });

  beforeEach(() => {
    ensureDirs();
    chmodSync(FAKE_CLI, 0o755);
    scratch = mkdtempSync(join(tmpdir(), "omb-engine-session-"));
  });

  afterEach(async () => {
    vi.useRealTimers();
    recorder?.stop();
    await instance?.dispose();
    await removeTempDir(scratch);
  });

  it("never loads a saved session into a cold child for a local model: it opens a fresh one from the transcript", async () => {
    await create();
    const recoveryText = "User: Remember ALPHA.\nAssistant: Remembered.\nUser: What did I say?";
    expect(await turn({ text: "What did I say?", model: LOCAL_MODEL, resumeCursor: "saved-session", recoveryText })).toMatchObject({ ok: true });
    expect(methods()).toEqual(["initialize", "session/new", "session/set_model", "session/prompt"]);
    const started = recorder.events.find((e): e is Extract<RuntimeEvent, { type: "session.started" }> => e.type === "session.started");
    expect(started).toMatchObject({ sessionId: "fake-acp-session", rebuilt: true });
    expect(JSON.parse(readFileSync(join(scratch, "dump.json.prompt.json"), "utf8"))).toEqual([{ type: "text", text: recoveryText }]);
  });

  it("still re-establishes the session the live child already holds, where nothing is restored from disk", async () => {
    await create();
    expect(await turn({ text: "one", model: LOCAL_MODEL, integrations: agents("first") })).toMatchObject({ ok: true });
    // a rotated token changes the session inputs, so the same child is asked to load its own live session
    expect(await turn({ text: "two", model: LOCAL_MODEL, resumeCursor: "fake-acp-session", integrations: agents("second") })).toMatchObject({ ok: true });
    expect(methods()).toEqual(["initialize", "session/new", "session/set_model", "session/prompt", "session/load", "session/set_model", "session/prompt"]);
  });

  it("still loads a saved session for the engine's own model", async () => {
    await create();
    expect(await turn({ text: "continue", model: "agent-default", resumeCursor: "saved-session" })).toMatchObject({ ok: true });
    expect(methods()).toEqual(["initialize", "session/load", "session/prompt"]);
  });

  it("waits 600 s of silence before stopping Atomic Engine, not 180 s", async () => {
    // Only the driver's own deadlines are stepped: the child and its pipes stay real.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await create(AtomicEngineDriver, { FAKE_ACP_MODE: "hang" });
    const { turnId } = await instance.adapter.sendTurn({ threadId: "t-engine-idle", text: "hi" });
    const errors = () => recorder.events.filter((e): e is Extract<RuntimeEvent, { type: "runtime.error" }> => e.type === "runtime.error" && e.turnId === turnId);
    // the fake logs the prompt once it holds it, which is after the driver armed the idle deadline
    const giveUp = performance.now() + 20_000;
    for (;;) {
      let sent = false;
      try { sent = methods().includes("session/prompt"); } catch { /* not written yet */ }
      if (sent) break;
      if (performance.now() > giveUp) throw new Error("the prompt was never sent");
      await new Promise((resolve) => setImmediate(resolve));
    }

    vi.advanceTimersByTime(599_000);
    await new Promise((resolve) => setImmediate(resolve));
    expect(errors()).toEqual([]);

    vi.advanceTimersByTime(1_000);
    expect(await recorder.until((e) => e.type === "turn.completed" && e.turnId === turnId)).toMatchObject({ ok: false });
    expect(errors().map((error) => error.message)).toEqual([expect.stringContaining("atomicEngine went fully silent 600 s after the message")]);
    // the stalled child's kill deadline is on the stepped clock too
    vi.advanceTimersByTime(5_000);
  });
});
