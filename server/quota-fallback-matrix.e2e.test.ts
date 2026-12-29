// The quota-limit fallback matrix, through the real server (Erick, 2026-12-16:
// "Usage Limit Reached ... You have reached your current quota for this
// period ... It's supposed to fall back", then "rigorous testing to ALL bots
// and future fallback works from every single class").
//
// Every cell of the matrix is one real turn:
//
//   model class (every entry of MODEL_CLASSES)
//   x direction (the first engine of the ladder is Claude, or is Grok)
//   x failure shape (a structured provider error, a limit hit after a tool or
//     after text the person already saw, and the quota page delivered as the
//     reply itself: plain, with a markdown head, after a tool, after text)
//   x bot kind (every tier of BOT_TIERS asking for that class, a bot routed
//     to that class by its own setting, and a bot pinned to the engine that
//     runs out).
//
// Each turn must finish on the other engine with nothing of the provider's
// quota words in the chat, the engine resting as usage_limited, and one
// engine_failover record. Falling back is silent (Erick, 2026-12-16, "no
// stopping of work or notifications when it falls back"): no card or
// question in the thread, no notification frame on the wire except the
// ordinary "done", and no Chief turn or message about it. Classes, tiers and shapes come from the canonical
// lists (shared/engine-tiers.ts and the tables below), so a class or tier
// added to them is covered by this file without editing it; a shape added to a
// fake CLI is added to the tables here.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { waitForExit } from "./testing/cleanup.ts";
import { openSse } from "./testing/sse.ts";
import { isPrimaryBot } from "../shared/primary-bot.ts";
import { BOT_TIERS, MODEL_CLASSES, type ModelClass } from "../shared/engine-tiers.ts";

/** The slices of the API's answers this test reads. */
interface Msg { role: string; kind: string; text?: string; card?: unknown; tool?: { name?: string; ok?: boolean; spoken?: string; summary?: string; input?: unknown; output?: unknown } }
interface Task { threadId: string; title: string; activity?: string; busy?: boolean; unread?: boolean; modelSelection: { instanceId: string } }
interface Bot { id: string; builtin?: string; threadId: string; busy?: boolean; messages: Msg[]; tasks: Task[] }
interface RuntimeEvent { type: string; providerInstanceId?: string }
interface Body {
  bots: Bot[]; bot: Bot; messages: Msg[];
  instances: { instanceId: string; models: { default: string } }[];
  entries: { kind: string; data: RuntimeEvent }[];
  engines: { instanceId: string; rest: unknown }[];
}

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = "http://127.0.0.1:" + PORT;
const CAPABILITY_KEY = "quota-fallback-matrix-capability-key-0123456789";
const posixOnly = describe.skipIf(process.platform === "win32");

type Direction = { name: string; first: "fakeClaude" | "fakeGrok"; second: "fakeClaude" | "fakeGrok"; ladder: Array<{ engine: string }>; shapes: Array<{ name: string; mode: string }> };
const DIRECTIONS: readonly Direction[] = [
  {
    name: "Claude runs out, Grok takes over", first: "fakeClaude", second: "fakeGrok", ladder: [{ engine: "claudeAgent" }, { engine: "grokAgent" }],
    shapes: [
      { name: "structured usage limit", mode: "usage-limit" },
      { name: "usage limit after text the person saw", mode: "usage-limit-after-text" },
      { name: "quota page as the reply", mode: "quota-page" },
      { name: "quota page with a markdown head", mode: "quota-page-markdown" },
      { name: "quota page after text the person saw", mode: "quota-page-after-text" },
    ],
  },
  {
    name: "Grok runs out, Claude takes over", first: "fakeGrok", second: "fakeClaude", ladder: [{ engine: "grokAgent" }, { engine: "claudeAgent" }],
    shapes: [
      { name: "structured 429 usage limit", mode: "usage-limit" },
      { name: "usage limit after a tool and text", mode: "grok-free-usage" },
      { name: "quota page as the reply", mode: "quota-page-reply" },
      { name: "quota page with a markdown head", mode: "quota-page-markdown" },
      { name: "quota page after a tool and text", mode: "quota-page-after-tool" },
    ],
  },
];
const QUOTA_WORDS = /usage limit|current quota|limit will reset|5 days, 12 hours/i;

posixOnly("quota-limit fallback matrix e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let claudeModeFile: string;
  let grokModeFile: string;
  let stderr = "";
  const models: Record<string, { instanceId: string; model: string }> = {};

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(BASE + path, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as Body };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot) => bot.id === id) as Bot;
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error("timed out waiting for " + what + ". stderr: " + stderr.slice(-3000));
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    expect((await api("POST", "/api/bots/" + botId + "/messages", { text })).status).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, 'the turn "' + text + '" to settle');
    return (await getBot(botId)).messages.slice(before);
  };
  const errorChips = (messages: Msg[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: Msg[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text as string);
  const personVisible = (messages: Msg[]) => messages
    .flatMap((message) => [message.text, message.tool?.name, message.tool?.spoken, message.tool?.summary, message.tool?.input, message.tool?.output])
    .filter(Boolean).join("\n");
  const events = async (threadId: string) =>
    (await api("GET", "/api/threads/" + threadId + "/events?limit=500")).body.entries.filter((entry) => entry.kind === "runtime").map((entry) => entry.data);
  const clearRests = async () => {
    for (const id of ["fakeClaude", "fakeGrok"]) await api("DELETE", "/api/engine-tiers/engines/" + id + "/rest");
  };

  const start = async (modelClass: ModelClass, direction: Direction) => {
    stderr = "";
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-quota-matrix-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    grokModeFile = join(home, "grok-mode");
    // Every tier asks for the class under test and both engines are graded in it, so the first
    // engine of the ladder is where each turn starts.
    const tierClass = modelClass;
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
      },
      engineTiers: {
        classes: Object.fromEntries(BOT_TIERS.map((tier) => [tier, tierClass])),
        ladders: Object.fromEntries(BOT_TIERS.map((tier) => [tier, direction.ladder.map((rung) => ({ ...rung, modelClass: tierClass }))])),
      },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY, OMB_MODEL_LEVELS_REFRESH: "0",
        FAKE_CLAUDE_AUTH_FILE: join(home, "claude-auth"), FAKE_CLAUDE_MODE_FILE: claudeModeFile, FAKE_ACP_MODE_FILE: grokModeFile,
        FAKE_ACP_PROMPT_LOG: join(home, "grok-prompts.jsonl") },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try {
        if ((await fetch(BASE + "/api/health")).ok) break;
      } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error("server never came up. stderr:\n" + stderr);
      if (child.exitCode !== null) throw new Error("server exited " + child.exitCode + ". stderr:\n" + stderr);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    const instances = (await api("GET", "/api/instances")).body.instances;
    for (const id of ["fakeClaude", "fakeGrok"]) {
      const instance = instances.find((entry) => entry.instanceId === id)!;
      models[id] = { instanceId: id, model: instance.models.default };
    }
    // Both engines are graded in the class under test, so a turn that needs
    // that class has both of them to use.
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: { [models.fakeClaude!.model]: modelClass, [models.fakeGrok!.model]: modelClass } }));
  };

  afterEach(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    if (home) rmSync(home, { recursive: true, force: true });
  });

  const newBot = async (kind: string, modelClass: ModelClass, direction: Direction, name: string) => {
    if (kind === "pinned") {
      const bot = (await api("POST", "/api/bots", { name, modelSelection: models[direction.first] })).body.bot;
      expect((await api("PATCH", "/api/bots/" + bot.id, { tier: "writing" })).status).toBe(200);
      return bot;
    }
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patch = kind === "class-routed" ? { tier: "writing", enginePin: false, modelClass } : { tier: kind, enginePin: false };
    const patched = await api("PATCH", "/api/bots/" + bot.id, patch);
    expect(patched.status, name + " " + JSON.stringify(patched.body)).toBe(200);
    return patched.body.bot;
  };
  const BOT_KINDS: readonly string[] = [...BOT_TIERS, "class-routed", "pinned"];

  for (const modelClass of MODEL_CLASSES) {
    for (const direction of DIRECTIONS) {
      it("class " + modelClass + ": " + direction.name + ", every tier, a class-routed bot and a pinned bot, every failure shape", async () => {
        await start(modelClass, direction);
        const failing = direction.first === "fakeClaude" ? claudeModeFile : grokModeFile;
        const other = direction.first === "fakeClaude" ? grokModeFile : claudeModeFile;
        const stream = await openSse(BASE + "/api/events");
        const chief = (await api("GET", "/api/bots")).body.bots.find(isPrimaryBot)!;
        try {
        for (const shape of direction.shapes) {
          for (const kind of BOT_KINDS) {
            const label = modelClass + " / " + direction.name + " / " + shape.name + " / " + kind;
            await clearRests();
            writeFileSync(other, "");
            writeFileSync(failing, shape.mode);
            const bot = await newBot(kind, modelClass, direction, "Matrix " + kind + " " + shape.mode);
            const seen = stream.frames.length;
            const messages = await turn(bot.id, "Draft the plan.");
            // Nothing stopped the work or asked for anything: no card, no question, no approval wait.
            expect(messages.filter((message) => message.card || message.kind === "options"), label).toEqual([]);
            // Nothing tried to get the person's attention: the only notification a turn raises is its own "done".
            const notified = stream.frames.slice(seen).filter((frame) => frame.kind === "notify").map((frame) => frame.notification?.kind);
            expect(notified.filter((kind) => kind !== "done"), label).toEqual([]);
            expect(errorChips(messages), label).toEqual([]);
            expect(personVisible(messages), label).not.toMatch(QUOTA_WORDS);
            expect(texts(messages).length, label).toBeGreaterThan(0);
            expect(texts(messages).at(-1), label).toBe(direction.second === "fakeClaude" ? "hello from fake claude" : "hello from fake acp");
            const all = await events(bot.threadId);
            const switched = all.filter((event) => event.type === "turn.engine_failover");
            // An orchestrator delegates, and the orchestrator tier can place the turn on the other engine
            // from the start (it needs an engine that can delegate and drive the computer); it then has
            // nothing to fall back from. Every other kind must start on the first engine of its ladder.
            if (!all.some((event) => event.providerInstanceId === direction.first)) {
              expect(kind, label + ": only an orchestrator may skip the first engine").toBe("orchestrator");
              expect(switched, label).toEqual([]);
              continue;
            }
            expect(switched, label).toHaveLength(1);
            expect(switched[0], label).toMatchObject({ reason: "usage_limited", attempt: 1, from: { instanceId: direction.first }, to: { instanceId: direction.second } });
            const resting = (await api("GET", "/api/engine-tiers")).body.engines.find((entry) => entry.instanceId === direction.first)!;
            expect(resting.rest, label).toMatchObject({ reason: "usage_limited" });
            // A usage limit moves this turn only: the thread (and a pin) keeps its own engine.
            const task = (await getBot(bot.id)).tasks.find((entry) => entry.threadId === bot.threadId)!;
            expect(task.modelSelection.instanceId, label).toBe(direction.first);
          }
        }
        // The Chief was never woken about any of it: its incidents thread holds records only, no reply to the person,
        // and the Chief is idle with nothing unread.
        await new Promise((resolve) => setTimeout(resolve, 1_500));
        const after = await getBot(chief.id);
        expect(Boolean(after.busy), "the Chief is idle").toBe(false);
        expect(after.tasks.some((task) => task.activity === "working" || task.busy), "no Chief turn runs").toBe(false);
        const incidents = after.tasks.find((task) => task.title === "Team incidents")!;
        expect(incidents, "the fallbacks are recorded").toBeDefined();
        const recorded = (await api("GET", "/api/threads/" + incidents.threadId + "/messages?limit=500")).body.messages;
        expect(recorded.filter((message) => message.kind !== "activity" && message.role === "bot"), "no Chief message about a fallback").toEqual([]);
        expect(recorded.filter((message) => message.kind === "text" || message.card)).toEqual([]);
        expect(Boolean(incidents.unread), "the incidents thread is not flagged unread").toBe(false);
        } finally { stream.close(); }
      }, 600_000);
    }
  }
});
