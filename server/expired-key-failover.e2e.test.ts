// The 2026-10-19 Chibi incident through the real server (docs/chibitek/
// engine-tiers.md, "Automatic failover"). Chibi had delegated to Executive
// Assistant; the delegated result woke Chibi to review it. Its engine,
// Codex, was signed out: Codex retried on its own and Atomic streamed ten
// "Reconnecting... n/5" lines into the chat. The turn then failed over to
// OpenCode, whose API key had expired. OpenCode answered with a JSON-RPC
// internal error ("Internal error: This API key has expired ..."), no
// pattern recognised it, the raw provider text reached the person, the turn
// died with "Did 0 tool calls", nothing rested, and every later turn hit the
// same dead key again.
//
// Now, modelled on OpenRouter's routing (any error is a reason to try the
// next candidate; a failing provider is deprioritised so it is not
// hammered): each failure moves the turn silently to the next engine, a dead
// key rests until it is replaced, a Codex 401 fails fast, and only when
// every engine is used up does the person see one plain line naming the
// account and where to fix it. Covered paths: direct chat, a routine run
// that delegates, and the delegated result waking the Chief (the resume).
//
// Fakes only, in a disposable home: OpenCode (the fake ACP agent with an
// expired key), Codex (the fake app-server reconnecting with 401), a Chief
// and a worker (fake ACP), and Claude (fake CLI) as the engine that works.
// POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROBE_PROMPT } from "./engine-probe.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const FAKE_CODEX = join(SERVER_DIR, "testing", "fake-codex-app-server.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
/** Any provider words, retry notice or raw error a person must never see. */
const RAW_WORDS = /Reconnecting|API key has expired|OpenCode Console|Internal error|Missing bearer|\b401\b|Unauthorized|secret store/i;

posixOnly("expired OpenCode key and signed-out Codex during a resumed delegated turn (e2e)", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let openCodeModeFile: string;
  let openCodePrompts: string;
  let chiefModeFile: string;
  let gateFile: string;
  let workerModeFile: string;
  let stderr = "";
  let stream: SseRecorder;
  let models: Record<string, string> = {};

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 45_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    const sent = await api("POST", `/api/bots/${botId}/messages`, { text });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before) as any[];
  };
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const shown = (messages: any[]) => JSON.stringify(messages.map((message) => ({ text: message.text, tool: message.tool?.name })));
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  const engine = async (instanceId: string) => (await api("GET", "/api/engine-tiers")).body.engines.find((entry: any) => entry.instanceId === instanceId);
  const openCodeTurns = () => (existsSync(openCodePrompts) ? readFileSync(openCodePrompts, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string) : [])
    .filter((text) => !text.includes(PROBE_PROMPT));
  /** Nothing about the failures reached any connected surface (desktop,
   * iPhone and the VS Code extension all read these frames). */
  const assertSilentFrames = (from: number, threadId: string) => {
    const runtime = stream.frames.slice(from).filter((frame) => frame.kind === "runtime").map((frame) => frame.event);
    expect(runtime.filter((event: any) => event.threadId === threadId && event.type === "runtime.error")).toEqual([]);
    expect(runtime.filter((event: any) => event.threadId === threadId && event.type === "content.delta").map((event: any) => event.delta).join(""))
      .not.toMatch(RAW_WORDS);
    const notified = stream.frames.slice(from).filter((frame) => frame.kind === "notify" && JSON.stringify(frame).includes(threadId)).map((frame) => frame.notification);
    expect(notified.filter((notification: any) => notification.kind !== "done")).toEqual([]);
  };
  const ALL = ["fakeOpenCode", "fakeCodex", "fakeClaude", "fakeChief", "fakeWorker"];
  const clearRests = async () => {
    for (const instanceId of ALL) await api("DELETE", `/api/engine-tiers/engines/${instanceId}/rest`);
  };
  const pinnedBot = async (name: string, instanceId: string) => {
    await clearRests();
    const bot = (await api("POST", "/api/bots", { name, modelSelection: { instanceId, model: models[instanceId] } })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "research" });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP, FAKE_CODEX]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-expired-key-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    openCodeModeFile = join(home, "opencode-mode");
    openCodePrompts = join(home, "opencode-prompts.ndjson");
    chiefModeFile = join(home, "chief-mode");
    gateFile = join(home, "worker-gate");
    workerModeFile = join(home, "worker-mode");
    writeFileSync(openCodeModeFile, "opencode-key-expired");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      features: { allBotCollaboration: true },
      instances: {
        // The fictional key is a test value: the fake never sends it anywhere.
        fakeOpenCode: { driver: "opencodeGo", displayName: "OpenCode", config: { cli: FAKE_ACP, fullAuto: true },
          environment: { OPENCODE_API_KEY: "sample-expired-test-key", FAKE_ACP_MODELS: "opencode-go/sample-model",
            FAKE_ACP_MODE_FILE: openCodeModeFile, FAKE_ACP_PROMPT_LOG: openCodePrompts } },
        fakeCodex: { driver: "codex", displayName: "Codex", config: { cli: FAKE_CODEX, fullAuto: true },
          environment: { FAKE_CODEX_MODE: "reconnecting-401" } },
        fakeClaude: { driver: "claudeAgent", displayName: "Claude", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeChief: { driver: "grokAgent", displayName: "Chief engine", config: { cli: FAKE_ACP, fullAuto: true },
          environment: { FAKE_ACP_MODE: "chief-delegate", FAKE_ACP_TASKID_FILE: join(home, "chief-task-id"), FAKE_ACP_MODE_FILE: chiefModeFile } },
        fakeWorker: { driver: "grokAgent", displayName: "Worker engine", config: { cli: FAKE_ACP, fullAuto: true },
          environment: { FAKE_ACP_MODE: "echo-gated", FAKE_ACP_GATE_FILE: gateFile, FAKE_ACP_MODE_FILE: workerModeFile } },
      },
      // Both dead engines come before a ready one, so the turn has to pass them.
      engineTiers: { ladders: { research: ["opencodeGo", "codex", "claudeAgent"].map((engine) => ({ engine, modelClass: "Reposado" })) } },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_LOCAL_HOSTS: "{}", OMB_ENGINE_PROBE_TICK_MS: "300" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(`${BASE}/api/health`)).ok) break;
      } catch {
        /* not up yet */
      }
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    await waitFor(async () => {
      const instances = (await api("GET", "/api/instances")).body.instances as any[];
      return ["fakeOpenCode", "fakeCodex", "fakeClaude", "fakeChief"].every((id) => instances.find((instance) => instance.instanceId === id)?.models?.default);
    }, "every fake engine to list its models");
    const instances = (await api("GET", "/api/instances")).body.instances as any[];
    models = Object.fromEntries(instances.map((instance) => [instance.instanceId, instance.models?.default]));
    // Every engine in Chibi's class (Reposado), as on Erick's Mac.
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: Object.fromEntries(
      ["fakeOpenCode", "fakeCodex", "fakeClaude", "fakeChief", "fakeWorker"].map((id) => [models[id], "Reposado"])) }));
    stream = await openSse(`${BASE}/api/events`);
  }, 90_000);

  afterAll(async () => {
    stream?.close();
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("direct chat: an expired OpenCode key fails over, rests until replaced, and is never sent the next turn", async () => {
    const bot = await pinnedBot("Sample Bot", "fakeOpenCode");
    const mark = stream.frames.length;
    const messages = await turn(bot.id, "Draft the weekly summary for Example Co.");
    expect(shown(messages.filter((message) => !message.tool?.terminal))).not.toMatch(RAW_WORDS);
    const switched = (await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover");
    // OpenCode's dead key, then the signed-out Codex. Neither did any work,
    // so neither spends a try (engine-failover.ts triesSpent, Erick
    // 2026-11-14): the turn walks past both to a ready engine and finishes
    // there, with no cap line and no chip.
    expect(switched.map((event: { reason: string; from: { instanceId: string }; to: { instanceId: string } }) => [event.reason, event.from.instanceId, event.to.instanceId])).toEqual([
      ["auth_failed", "fakeOpenCode", "fakeCodex"],
      ["auth_failed", "fakeCodex", expect.stringMatching(/^fake(Claude|Acp)$/i)],
    ]);
    expect(errorChips(messages), shown(messages)).toEqual([]);
    expect(texts(messages)).toEqual([expect.stringMatching(/^hello from fake (claude|acp)$/)]);
    assertSilentFrames(mark, bot.threadId);
    // Settings > AI & accounts shows the dead key, and it outlives the
    // 30-minute sign-in rest and every "signed in" refresh.
    const opencode = await engine("fakeOpenCode");
    expect(opencode.rest).toMatchObject({ reason: "auth_failed", needsSignIn: true, keyExpired: true });
    expect(opencode.rest.until).toBeGreaterThan(Date.now() + 24 * 60 * 60_000);
    await api("GET", "/api/instances");
    expect((await engine("fakeOpenCode")).rest).toMatchObject({ keyExpired: true });

    // The next turn never reaches the dead key.
    const sent = openCodeTurns().length;
    const next = await turn(bot.id, "And the action items?");
    expect(errorChips(next)).toEqual([]);
    expect(texts(next)).toEqual([expect.stringMatching(/^hello from fake (claude|acp)$/)]);
    expect(openCodeTurns()).toHaveLength(sent);
  }, 120_000);

  it("direct chat: a signed-out Codex fails at its first 401 reconnect, and the turn walks past the next engine's dead key to one that works", async () => {
    const bot = await pinnedBot("Sample Codex Bot", "fakeCodex");
    const mark = stream.frames.length;
    const startedAt = Date.now();
    const messages = await turn(bot.id, "Summarise alex@example.com's notes.");
    // The plain line names the expired key in the person's terms; nothing
    // else carries a provider's own words.
    expect(shown(messages.filter((message) => !message.tool?.terminal))).not.toMatch(RAW_WORDS);
    expect(shown(messages)).not.toMatch(/OpenCode Console|Internal error|Missing bearer|\b401\b|Unauthorized|secret store|Reconnecting/i);
    // Codex's 401 moves the turn on at once. The research ladder's own rung
    // (the expired OpenCode key) is walked next, in rung order, before any
    // other subscription takes it. Both failed on their account alone, so
    // neither spends a try: the turn goes on to a ready engine and finishes.
    const switched = (await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover");
    expect(switched.map((event: { reason: string; from: { instanceId: string }; to: { instanceId: string } }) => [event.reason, event.from.instanceId, event.to.instanceId])).toEqual([
      ["auth_failed", "fakeCodex", "fakeOpenCode"],
      ["auth_failed", "fakeOpenCode", expect.stringMatching(/^fake(Claude|Acp)$/i)],
    ]);
    expect(errorChips(messages), shown(messages)).toEqual([]);
    expect(texts(messages)).toEqual([expect.stringMatching(/^hello from fake (claude|acp)$/)]);
    assertSilentFrames(mark, bot.threadId);
    // No waiting through ten reconnects.
    expect(Date.now() - startedAt).toBeLessThan(30_000);

    // Both rest, so the next turn starts on a free engine and finishes there.
    const next = await turn(bot.id, "Try again, please.");
    expect(errorChips(next)).toEqual([]);
    expect(texts(next)).toEqual([expect.stringMatching(/^hello from fake (claude|acp)$/)]);
  }, 90_000);

  it("routine + delegation + resume: the Chief's wake after the delegated result fails over silently past the expired key", async () => {
    await clearRests();
    rmSync(gateFile, { force: true });
    rmSync(chiefModeFile, { force: true });
    const worker = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${worker.id}`, { name: "LongWorker", section: "Operations", modelSelection: { instanceId: "fakeWorker", model: models.fakeWorker } });
    const chief = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${chief.id}`, { name: "Sample Chief", section: "Operations", chiefOfStaff: true,
      modelSelection: { instanceId: "fakeChief", model: models.fakeChief } });
    for (const existing of (await api("GET", "/api/bots")).body.bots) {
      if (existing.id !== worker.id && existing.id !== chief.id) await api("PATCH", `/api/bots/${existing.id}`, { hidden: true });
    }
    const created = await api("POST", "/api/routines", { name: "Sample weekly review", prompt: "ASSIGN_TO_PEER: have @LongWorker handle the long task.",
      botId: chief.id, enabled: false, schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const started = await api("POST", `/api/routines/${created.body.routine.id}/run`);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    let threadId = "";
    await waitFor(async () => {
      threadId = (await api("GET", "/api/routines")).body.runs.find((run: any) => run.id === started.body.run.id)?.threadId ?? "";
      return Boolean(threadId);
    }, "the routine's thread");
    const threadMessages = async () => (await api("GET", `/api/threads/${threadId}/messages?limit=200`)).body.messages as any[];
    await waitFor(async () => (await threadMessages()).some((message: any) => message.kind === "text" && message.text?.includes("assigned: Delegation queued"))
      && !(await getBot(chief.id)).busy, "the Chief to delegate").catch(async (error) => {
      throw new Error(`${error.message}\nchief messages: ${shown(await threadMessages())}`);
    });

    // While the worker runs, the Chief's own engine loses its key: the
    // wake that reviews the delegated result is the turn that fails.
    writeFileSync(chiefModeFile, "opencode-key-expired");
    const mark = stream.frames.length;
    writeFileSync(gateFile, "go");
    await waitFor(async () => !(await getBot(chief.id)).busy && (await threadMessages()).some((message: any) => message.kind === "text"
      && /^hello from fake (claude|acp)$/.test(message.text ?? "") && message.from?.botId !== worker.id), "the Chief's wake to finish on another engine", 60_000)
      .catch(async (error) => { throw new Error(`${error.message}\nchief messages: ${shown(await threadMessages())}`); });
    const chiefMessages = await threadMessages();
    expect(errorChips(chiefMessages)).toEqual([]);
    expect(shown(chiefMessages)).not.toMatch(RAW_WORDS);
    const timeline = [...await events(threadId), ...await events(chief.threadId)];
    expect(timeline.some((event: any) => event.type === "turn.engine_failover" && event.reason === "auth_failed"
      && event.from?.instanceId === "fakeChief")).toBe(true);
    for (const id of new Set([threadId, chief.threadId])) assertSilentFrames(mark, id);
    expect((await engine("fakeChief")).rest).toMatchObject({ keyExpired: true });
    writeFileSync(chiefModeFile, "");
  }, 120_000);

  it("delegated bot thread: the worker's own turn fails over past its dead key and the other dead accounts, with no raw words", async () => {
    await clearRests();
    writeFileSync(gateFile, "go");
    writeFileSync(workerModeFile, "opencode-key-expired");
    const worker = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${worker.id}`, { name: "LongWorker", section: "Support", modelSelection: { instanceId: "fakeWorker", model: models.fakeWorker } });
    const chief = (await api("POST", "/api/bots")).body.bot;
    await api("PATCH", `/api/bots/${chief.id}`, { name: "Sample Support Chief", section: "Support", chiefOfStaff: true,
      modelSelection: { instanceId: "fakeChief", model: models.fakeChief } });
    for (const existing of (await api("GET", "/api/bots")).body.bots) {
      if (existing.id !== worker.id && existing.id !== chief.id) await api("PATCH", `/api/bots/${existing.id}`, { hidden: true });
    }
    const created = await api("POST", "/api/routines", { name: "Sample support sweep", prompt: "ASSIGN_TO_PEER: have @LongWorker handle the long task.",
      botId: chief.id, enabled: false, schedule: { type: "interval", everyMinutes: 60, anchorAt: Date.now() + 3_600_000 } });
    const started = await api("POST", `/api/routines/${created.body.routine.id}/run`);
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const mark = stream.frames.length;
    const workerThreads = async () => ((await getBot(worker.id)).tasks as any[]).map((task) => task.threadId as string);
    await waitFor(async () => {
      for (const threadId of await workerThreads()) {
        if ((await events(threadId)).some((event: any) => event.type === "turn.engine_failover" && event.from?.instanceId === "fakeWorker")) return true;
      }
      return false;
    }, "the worker's turn to fail over", 60_000);
    await waitFor(async () => !(await getBot(worker.id)).busy, "the worker to finish", 60_000);
    for (const threadId of await workerThreads()) {
      const messages = (await api("GET", `/api/threads/${threadId}/messages?limit=200`)).body.messages as any[];
      // The worker's dead key moves the turn on. Codex is signed out and
      // OpenCode's key is dead in this fixture too; none of those spends a
      // try, so the turn walks on until an engine answers, and the eight-
      // engine ceiling is never near. No chip, no cap line, no raw words.
      const switched = (await events(threadId)).filter((event: any) => event.type === "turn.engine_failover");
      expect(switched.length).toBeGreaterThanOrEqual(1);
      expect(switched.length).toBeLessThanOrEqual(3);
      expect(switched[0]).toMatchObject({ reason: "auth_failed", from: { instanceId: "fakeWorker" } });
      expect(errorChips(messages), shown(messages)).toEqual([]);
      expect(shown(messages.filter((message) => !message.tool?.terminal))).not.toMatch(RAW_WORDS);
      expect(shown(messages)).not.toMatch(/OpenCode Console|Internal error|Missing bearer|\b401\b|Unauthorized|secret store|Reconnecting/i);
      assertSilentFrames(mark, threadId);
    }
    expect((await engine("fakeWorker")).rest).toMatchObject({ keyExpired: true });
    writeFileSync(workerModeFile, "");
  }, 120_000);

  it("only when every engine is used up: one plain line naming the expired key and where to fix it, never the provider's words", async () => {
    const bot = await pinnedBot("Sample Last Bot", "fakeOpenCode");
    for (const instanceId of ALL.filter((id) => id !== "fakeOpenCode")) {
      expect((await api("POST", `/api/engine-tiers/engines/${instanceId}/rest`)).status).toBe(200);
    }
    // Mid-turn: OpenCode's key is dead and nothing else is free.
    const messages = await turn(bot.id, "One more pass, please.");
    const chips = errorChips(messages);
    expect(chips, shown(messages)).toHaveLength(1);
    expect(chips[0].tool.name).toMatch(/OpenCode's API key has expired/);
    expect(chips[0].tool.name).toContain("Settings > AI & accounts");
    expect(chips[0].tool.errorCategory).toBe("account");
    expect(shown(messages)).not.toMatch(/OpenCode Console|Internal error|secret store/);

    // The next turn is refused up front with the same plain line, as data.
    const sent = openCodeTurns().length;
    const refused = await api("POST", `/api/bots/${bot.id}/messages`, { text: "One more pass." });
    expect(refused.status).toBe(409);
    expect(refused.body.category).toBe("account");
    expect(refused.body.error).toContain("OpenCode's API key has expired");
    expect(refused.body.error).toContain("Settings > AI & accounts");
    expect(openCodeTurns()).toHaveLength(sent);
    await clearRests();
  }, 90_000);
});
