import { chmodSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { invalidateBrokenCheckpoint, isAntigravityCheckpointReply } from "./checkpoint-recovery.ts";
import { Store } from "./store.ts";
import { DATA_DIR, ensureDirs } from "./config.ts";
import { createAcpDriver } from "./drivers/acp/core.ts";
import { recordEvents } from "./testing/events.ts";
import { engineIsFresh } from "./turn-context.ts";

const checkpoint = "Agent execution error: could not find doneCh for checkpoint";
afterEach(() => {
  for (const key of ["FAKE_ACP_MODE_FILE", "FAKE_ACP_DUMP", "FAKE_ACP_RPC_FAILURE_FILE", "FAKE_ACP_RPC_APPEND_FILE", "FAKE_ACP_RPC_FAILURE_AFTER_OUTPUT", "FAKE_ACP_DUMP_PROMPT"]) delete process.env[key];
});

it.each(["rpc", "rpc-after-output", "reply"])("invalidates only the broken checkpoint durably, without replaying the failed turn (output: %s)", async (mode) => {
  ensureDirs();
  const store = new Store(() => ({ instanceId: "antigravity", model: "test-model" }));
  const bot = store.createBot({ name: "Checkpoint test" });
  const threadId = bot.threadId;
  const message = store.appendMessage(threadId, { role: "user", kind: "text", text: "First line\nSecond line" });
  store.setResumeCursor(bot.id, "antigravity", "broken-session", threadId);
  store.setResumeCursor(bot.id, "codex", "unrelated-session", threadId);
  const failureFile = join(DATA_DIR, "checkpoint-error.json");
  const callsFile = join(DATA_DIR, `checkpoint-calls-${mode}.jsonl`);
  const promptFile = join(DATA_DIR, "checkpoint-prompt.json");
  process.env.FAKE_ACP_RPC_FAILURE_FILE = failureFile;
  process.env.FAKE_ACP_RPC_APPEND_FILE = callsFile;
  process.env.FAKE_ACP_DUMP = promptFile;
  process.env.FAKE_ACP_DUMP_PROMPT = "1";
  if (mode === "rpc-after-output") process.env.FAKE_ACP_RPC_FAILURE_AFTER_OUTPUT = "1";
  // Deliberately not -32603: the session must close for the known checkpoint
  // failure even if the upstream uses a different JSON-RPC code.
  writeFileSync(failureFile, JSON.stringify({ code: -32000, message: checkpoint }));
  if (mode === "reply") { unlinkSync(failureFile); process.env.FAKE_ACP_MODE_FILE = join(DATA_DIR, "checkpoint-mode"); writeFileSync(process.env.FAKE_ACP_MODE_FILE, "checkpoint-reply"); }
  const cli = resolve("server/testing/fake-acp-cli.ts");
  chmodSync(cli, 0o755);
  const driver = createAcpDriver({
    driverKind: "antigravityAgent", displayName: "Checkpoint fixture", nativeSource: "test.acp",
    models: { default: "test-model", options: [{ id: "test-model", label: "Test" }] },
    defaultCli: cli, spawnArgs: () => [], loginNote: "unused", pickAuthMethod: () => null,
    authFailure: "continue", isAuthenticated: () => true, resumeMethod: "resume",
  });
  const instance = await driver.create({ instanceId: "antigravity", displayName: undefined, enabled: true, environment: {}, config: { cli, fullAuto: false } });
  const recorder = recordEvents(instance.adapter);
  const off = instance.adapter.onEvent((event) => {
    if (event.type === "runtime.error") invalidateBrokenCheckpoint(store, bot.id, instance.driverKind, { ...event, providerInstanceId: instance.instanceId });
  });
  try {
    const failed = await instance.adapter.sendTurn({ threadId, text: message.text!, resumeCursor: "broken-session" });
    expect(await recorder.until((e) => e.type === "turn.completed" && e.turnId === failed.turnId)).toMatchObject({ ok: false });
    expect(instance.adapter.hasSession(threadId)).toBe(false);
    const calls = () => readFileSync(callsFile, "utf8").trim().split("\n").map((line) => JSON.parse(line));
    expect(calls().filter((c) => c.method === "session/prompt")).toHaveLength(1);
    const restored = new Store(() => ({ instanceId: "antigravity", model: "test-model" }));
    const task = restored.taskByThread(bot.id, threadId)!;
    expect(task.resumeCursors).toEqual({ codex: "unrelated-session" });
    expect(restored.messagesFor(threadId)).toContainEqual(expect.objectContaining({ id: message.id, text: message.text }));
    expect(engineIsFresh({ instanceId: "antigravity", lastInstanceId: "antigravity", resumeCursors: task.resumeCursors, transcript: [{ role: "user", text: message.text! }] })).toBe(true);
    if (mode !== "reply") unlinkSync(failureFile);
    delete process.env.FAKE_ACP_MODE_FILE;
    const next = await instance.adapter.sendTurn({ threadId, text: "User: First line\nSecond line\nUser: Continue", sessionReset: true });
    expect(await recorder.until((e) => e.type === "turn.completed" && e.turnId === next.turnId)).toMatchObject({ ok: true });
    expect(calls().filter((c) => c.method === "session/resume")).toHaveLength(1);
    expect(calls().filter((c) => c.method === "session/new")).toHaveLength(1);
    expect(readFileSync(`${promptFile}.prompt.json`, "utf8")).toContain("First line\\nSecond line");
  } finally {
    off(); recorder.stop(); await instance.dispose();
  }
});

it.each([
  ["grokAgent", checkpoint],
  ["antigravityAgent", "temporary server error"],
])("preserves unrelated cursors for %s / %s", (kind, message) => {
  ensureDirs();
  const store = new Store(() => ({ instanceId: "engine", model: "test-model" }));
  const bot = store.createBot({ name: "Unaffected" });
  store.setResumeCursor(bot.id, "engine", "keep", bot.threadId);
  invalidateBrokenCheckpoint(store, bot.id, kind, {
    eventId: "error", provider: kind, createdAt: new Date().toISOString(), threadId: bot.threadId, providerInstanceId: "engine", type: "runtime.error", message,
  });
  expect(store.taskByThread(bot.id, bot.threadId)?.resumeCursors.engine).toBe("keep");
});

it("does not treat quoted checkpoint errors as failed replies", () => {
  expect(isAntigravityCheckpointReply("antigravityAgent", `Here is the error: ${checkpoint}`)).toBe(false);
  expect(isAntigravityCheckpointReply("grokAgent", checkpoint)).toBe(false);
});
