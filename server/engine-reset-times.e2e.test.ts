// Reset times through the real server (docs/chibitek/engine-tiers.md,
// "Automatic failover", step 3): an engine that runs out rests until the
// time its harness stated, read in the zone it named, and no turn tries it
// before then; the rest history keeps the model, the harness's own words
// and whether the time was stated, and marks when the engine came back. A
// reset an agent sent only as data (Gemini's RetryInfo retryDelay) counts
// the same, and the pay-per-use notice names the earliest real return.
//
// Fakes: Claude (fake CLI, "usage-limit-stated" with a reset in
// Asia/Kolkata, UTC+05:30), a flat-plan engine (the fake ACP agent,
// "quota-retry-info") and a pay-per-use API key (an OpenAI-compatible engine
// on a local fixture; Hermes runs Nous only), in a disposable home.
// POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const KEY_MODEL = "sonar-pro";
const KEY_REPLY = "hello from the API key";
const MINUTE = 60_000;
/** Asia/Kolkata is UTC+05:30 all year. */
const KOLKATA_OFFSET_MS = 330 * MINUTE;

/** The pay-per-use key's provider: one model, one streamed reply. */
function fakeKeyProvider(): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url?.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: KEY_MODEL }] }));
    }
    req.resume();
    const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame({ content: KEY_REPLY }, "stop") + "data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

posixOnly("engine reset times e2e", () => {
  let child: ChildProcess;
  let keyProvider: Server;
  let home: string;
  let dataDir: string;
  let claudeModeFile: string;
  let claudeLimitFile: string;
  let claudePrompts: string;
  let flatModeFile: string;
  let stderr = "";
  let claudeModel: string;
  /** The instant Claude's stated reset names. */
  let claudeBack: number;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
  const threadModel = async (botId: string, threadId: string) =>
    (await getBot(botId)).tasks.find((task: any) => task.threadId === threadId).modelSelection;
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    expect((await api("POST", `/api/bots/${botId}/messages`, { text })).status).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before) as any[];
  };
  const writingBot = async (name: string) => {
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing", enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const engines = async () => (await api("GET", "/api/engine-tiers")).body;
  const engine = async (instanceId: string) => (await engines()).engines.find((entry: any) => entry.instanceId === instanceId);
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const failovers = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries
      .filter((entry: any) => entry.kind === "runtime" && entry.data.type === "turn.engine_failover").map((entry: any) => entry.data);

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    keyProvider = await fakeKeyProvider();
    home = mkdtempSync(join(tmpdir(), "omb-engine-reset-times-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    claudeLimitFile = join(home, "claude-limit-text");
    claudePrompts = join(home, "claude-prompts");
    flatModeFile = join(home, "flat-mode");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeFlat: { driver: "customAcp", displayName: "Flat plan", config: { cli: FAKE_ACP }, environment: { FAKE_ACP_MODE_FILE: flatModeFile } },
        fakeKey: { driver: "openai-compat", displayName: "Pay-per-use key",
          config: { url: `http://127.0.0.1:${(keyProvider.address() as AddressInfo).port}/v1`, apiKeyEnv: "KEY_FIXTURE_KEY", model: KEY_MODEL, provider: "" } },
      },
      // Writing: two subscriptions, then a pay-per-use API key.
      // The default run-out policy (ask-before-paid) stops before that key;
      // this fixture follows the pay-per-use notice, so it allows the key.
      engineTiers: { connectionRunOut: "keep-going",
        ladders: { writing: [{ engine: "claudeAgent" }, { engine: "customAcp" }, { engine: "fakeKey" }] } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", FAKE_CLAUDE_MODE_FILE: claudeModeFile, FAKE_CLAUDE_LIMIT_TEXT_FILE: claudeLimitFile,
        FAKE_CLAUDE_PROMPTS: claudePrompts, KEY_FIXTURE_KEY: "synthetic-fixture-key" },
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
      const key = (await api("GET", "/api/instances")).body.instances.find((instance: any) => instance.instanceId === "fakeKey");
      return Boolean(key?.models?.options?.some((option: any) => option.id === KEY_MODEL));
    }, "the key to list its model");
    claudeModel = (await api("GET", "/api/instances")).body.instances.find((instance: any) => instance.instanceId === "fakeClaude").models.default;
  }, 60_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    keyProvider?.closeAllConnections();
    await new Promise<void>((resolve) => (keyProvider ? keyProvider.close(() => resolve()) : resolve()));
    rmSync(home, { recursive: true, force: true });
  });

  it("rests Claude until the time it stated in its zone, keeps its words, and passes over it until then", async () => {
    // A time of day about ten minutes out, as Claude Code prints it, in
    // Kolkata's wall clock: "resets 9:47pm (Asia/Kolkata)".
    claudeBack = Math.ceil((Date.now() + 10 * MINUTE) / MINUTE) * MINUTE;
    const wall = new Date(claudeBack + KOLKATA_OFFSET_MS);
    const hour = wall.getUTCHours();
    const resetText = `resets ${hour % 12 || 12}:${String(wall.getUTCMinutes()).padStart(2, "0")}${hour < 12 ? "am" : "pm"} (Asia/Kolkata)`;
    writeFileSync(claudeLimitFile, `You've hit your limit · ${resetText}`);
    writeFileSync(claudeModeFile, "usage-limit-stated");

    const bot = await writingBot("Briefings");
    const messages = await turn(bot.id, "Draft today's briefing.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake acp"]);
    expect(await failovers(bot.threadId)).toEqual([expect.objectContaining({ reason: "usage_limited", from: expect.objectContaining({ instanceId: "fakeClaude" }),
      to: expect.objectContaining({ instanceId: "fakeFlat" }), restingUntil: claudeBack })]);

    // Resting exactly until the stated instant, and logged with its words.
    expect((await engine("fakeClaude")).rest).toMatchObject({ reason: "usage_limited", until: claudeBack });
    const record = (await engines()).restHistory[0];
    expect(record).toMatchObject({ instanceId: "fakeClaude", reason: "usage_limited", until: claudeBack, model: claudeModel, resetText, resetStated: true });
    expect(record.backAt).toBeUndefined();
    const persisted = JSON.parse(readFileSync(join(dataDir, "engine-rest.json"), "utf8"));
    expect(persisted.history[0]).toMatchObject({ instanceId: "fakeClaude", until: claudeBack, model: claudeModel, resetText, resetStated: true });

    // Before that time, a new turn goes past Claude without trying it.
    rmSync(claudePrompts, { force: true });
    const next = await writingBot("Recaps");
    const nextMessages = await turn(next.id, "Recap the week.");
    expect(errorChips(nextMessages)).toEqual([]);
    expect(texts(nextMessages)).toEqual(["hello from fake acp"]);
    expect(await threadModel(next.id, next.threadId)).toMatchObject({ instanceId: "fakeFlat" });
    expect(await failovers(next.threadId)).toEqual([]);
    expect(existsSync(claudePrompts) ? readFileSync(claudePrompts, "utf8") : "").not.toContain("Recap the week.");
  }, 60_000);

  it("rests an engine whose reset came only as data, and the pay-per-use notice names the earliest real return", async () => {
    // The flat plan answers with Gemini's RESOURCE_EXHAUSTED; its only reset
    // is RetryInfo's retryDelay (an hour). Claude still rests until its
    // stated time, so the turn runs on the pay-per-use key.
    writeFileSync(flatModeFile, "quota-retry-info");
    const startedAt = Date.now();
    const bot = await writingBot("Content");
    const messages = await turn(bot.id, "Write the newsletter.").finally(() => rmSync(flatModeFile, { force: true }));
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual([KEY_REPLY]);
    // The turn finished on the pay-per-use key; a usage limit moves that turn
    // only, so the thread keeps its own engine (connection-cap failover).
    expect((await failovers(bot.threadId)).at(-1)).toMatchObject({ reason: "usage_limited", to: { instanceId: "fakeKey", model: KEY_MODEL } });
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeFlat" });

    const view = await engines();
    const flat = view.engines.find((entry: any) => entry.instanceId === "fakeFlat").rest;
    expect(flat.until).toBeGreaterThanOrEqual(startedAt + 60 * MINUTE);
    expect(flat.until).toBeLessThanOrEqual(Date.now() + 60 * MINUTE);
    expect(view.restHistory[0]).toMatchObject({ instanceId: "fakeFlat", reason: "usage_limited", until: flat.until,
      resetText: "retryDelay: 3600s", resetStated: true });
    // Claude's stated reset, ten minutes out, is the soonest back: not the
    // flat plan's hour, and not a guessed cool-down.
    expect(view.payPerUse[0]).toMatchObject({ resumesAt: claudeBack });
    expect(view.payPerUse[0].endedAt).toBeUndefined();
  }, 60_000);

  it("marks Claude back when it next finishes a turn after its rest ended", async () => {
    await api("DELETE", "/api/engine-tiers/engines/fakeFlat/rest");
    rmSync(claudeModeFile, { force: true });
    const clearedAt = Date.now();
    expect((await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest")).status).toBe(200);
    const bot = await writingBot("Operations");
    const messages = await turn(bot.id, "Check the calendar.");
    expect(errorChips(messages)).toEqual([]);
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeClaude" });

    const record = (await engines()).restHistory.find((entry: any) => entry.instanceId === "fakeClaude");
    expect(record).toMatchObject({ reason: "usage_limited", resetStated: true, endedBy: "person" });
    expect(record.backAt).toBeGreaterThanOrEqual(clearedAt);
    expect(record.backAt).toBeLessThanOrEqual(Date.now());
    // The flat plan has not run since its rest was cleared: not back yet.
    expect((await engines()).restHistory.find((entry: any) => entry.instanceId === "fakeFlat").backAt).toBeUndefined();
  }, 60_000);
});
