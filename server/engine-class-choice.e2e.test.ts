// Running turns retain their starting class; newer sweep and company-cost protections remain intact.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { WireBot, WireMessage, WireTask } from "../shared/wire.ts";
import type { BotClassChoices } from "../shared/engine-tiers.ts";
import type { UsageRow } from "./usage-ledger.ts";
import { PRIMARY_BOT_THREAD_TITLE } from "./primary-bot.ts";

interface TestBot extends WireBot { messages: WireMessage[] }
interface ApiBody extends Omit<BotClassChoices, "bot"> {
  bots: TestBot[]; bot: TestBot; task: WireTask; error?: string;
  instances: Array<{ instanceId: string; models: { default: string } }>;
  entries: Array<{ kind: string; data: { type: string; droppedClass?: boolean } }>;
}

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("engine class choice e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let claudeModeFile: string;
  let limitGate: string;
  let stderr = "";
  let claudeModel: string;

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as ApiBody };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot) => bot.id === id)!;
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry) => entry.kind === "runtime").map((entry) => entry.data);
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [] as UsageRow[];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as UsageRow));
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-engine-class-choice-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    limitGate = join(home, "limit-gate");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
        // Billed per token (an OpenAI API account), so it is in every
        // ladder's key band; nothing grades its model.
        companyKey: { driver: "customAcp", displayName: "Company key", account: "openai", config: { cli: FAKE_ACP } },
      },
      engineTiers: {
        classes: { orchestrator: "Reposado", routine: "Reposado", writing: "Plata" },
        ladders: {
          writing: [{ engine: "claudeAgent" }, { engine: "grokAgent" }],
          // Chibi's own ladder and the one its sweep turns walk differ, so a
          // preview of the wrong one shows.
          orchestrator: [{ engine: "fakeGrok" }],
          routine: [{ engine: "fakeClaude" }],
        },
      },
    }));
    // Grok counts as signed in when its CLI's auth file exists (drivers/acp/grok.ts).
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", FAKE_CLAUDE_MODE_FILE: claudeModeFile, FAKE_CLAUDE_LIMIT_GATE: limitGate },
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
      const instances = (await api("GET", "/api/instances")).body.instances;
      return ["fakeClaude", "fakeGrok", "companyKey"].every((id) => instances.find((instance) => instance.instanceId === id)?.models?.default);
    }, "every engine to list a model");
    claudeModel = (await api("GET", "/api/instances")).body.instances.find((instance) => instance.instanceId === "fakeClaude")!.models.default;
  }, 60_000);

  beforeEach(async () => {
    rmSync(claudeModeFile, { force: true });
    rmSync(limitGate, { force: true });
    rmSync(`${limitGate}.waiting`, { force: true });
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest");
  });

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("keeps a running turn on the class it started with when a class is chosen mid-turn; the next turn takes the new one", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Briefings" })).body.bot;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing", enginePin: false })).status).toBe(200);
    writeFileSync(claudeModeFile, "usage-limit-gated");
    expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Draft today's briefing." })).status).toBe(202);
    await waitFor(() => existsSync(`${limitGate}.waiting`), "the turn to start on Claude");

    // Mid-turn, the person puts this thread on Mezcal.
    const chosen = await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Mezcal" });
    expect(chosen.status, JSON.stringify(chosen.body)).toBe(200);
    writeFileSync(limitGate, "");
    await waitFor(async () => !(await getBot(bot.id)).busy, "the turn to settle");

    // The turn failed over in Writing's class (Plata), on Writing's ladder.
    const switched = (await events(bot.threadId)).filter((event) => event.type === "turn.engine_failover");
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ reason: "usage_limited", from: { instanceId: "fakeClaude" }, to: { instanceId: "fakeGrok" }, toClass: "Plata" });
    expect(switched[0].droppedClass).toBeUndefined();
    // The choice stands for the next turn.
    const choices = (await api("GET", `/api/bots/${bot.id}/model-classes?threadId=${bot.threadId}`)).body;
    expect(choices.thread).toEqual({ kind: "class", modelClass: "Mezcal" });
  }, 60_000);

  it("replaces a previous Añejo selection when Plata is saved as the thread and bot default", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Atlas" })).body.bot;
    const previous = "claude-haiku-4-5";
    for (const [model, modelClass] of [[claudeModel, "Plata"], [previous, "Añejo"]]) {
      expect((await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass })).status).toBe(200);
    }
    try {
      expect((await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing" })).status).toBe(200);
      expect((await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, {
        modelSelection: { instanceId: "fakeClaude", model: previous }, updateBotDefault: true,
      })).status).toBe(200);
      const saved = await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Plata", updateBotDefault: true });
      expect(saved.status).toBe(200);
      expect(saved.body.bot.modelClass).toBe("Plata");
      expect(saved.body.bot.tasks?.find(task => task.threadId === bot.threadId)?.modelSelection).toEqual({ instanceId: "fakeClaude", model: claudeModel });
      const preview = (await api("GET", `/api/bots/${bot.id}/model-classes?threadId=${bot.threadId}`)).body;
      expect(preview.options.find(option => option.modelClass === "Plata")?.selection).toEqual({ instanceId: "fakeClaude", model: claudeModel });
      expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Check the saved class." })).status).toBe(202);
      await waitFor(async () => !(await getBot(bot.id)).busy, "the Plata turn to settle");
      expect((await getBot(bot.id)).tasks?.find(task => task.threadId === bot.threadId)?.modelSelection).toEqual({ instanceId: "fakeClaude", model: claudeModel });
    } finally {
      for (const model of [claudeModel, previous]) await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: null });
    }
  }, 60_000);

  it("does not turn a manually named thread into an internal sweep", async () => {
    const chibi = (await api("GET", "/api/bots")).body.bots.find((bot) => bot.builtin === "chibi")!;
    const created = await api("POST", `/api/bots/${chibi.id}/tasks`, { title: PRIMARY_BOT_THREAD_TITLE });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const sweep = created.body.task.threadId as string;

    const onSweep = (await api("GET", `/api/bots/${chibi.id}/model-classes?threadId=${sweep}`)).body;
    expect(onSweep.options).toHaveLength(4);
    expect(onSweep.tier).toBe("orchestrator");
    const own = (await api("GET", `/api/bots/${chibi.id}/model-classes?threadId=${chibi.threadId}`)).body;
    expect(onSweep.options).toEqual(own.options);
  });

  it("refuses automatic premium company compute when the chosen class has no eligible lower-cost model", async () => {
    // The company Claude model is Mezcal; the company key's model is graded by nothing.
    expect((await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(claudeModel)}`, { modelClass: "Mezcal" })).status).toBe(200);
    const created = await api("POST", "/api/personal-bot", { name: "Sunny" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const personal = created.body.bot;
    expect((await api("PATCH", `/api/bots/${personal.id}`, { tier: "writing", enginePin: false })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${personal.id}/tasks/${personal.threadId}`, { modelClass: "Mezcal" })).status).toBe(200);

    // A company key whose model is Mezcal too is never offered.
    const keyModel = (await api("GET", "/api/instances")).body.instances.find((entry) => entry.instanceId === "companyKey")!.models.default;
    expect((await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(keyModel)}`, { modelClass: "Mezcal" })).status).toBe(200);
    const refused = await api("POST", `/api/bots/${personal.id}/messages`, { text: "Plan my Saturday." });
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(refused.body.error).toContain("No available AI model");

    // Ungraded, the key counts as the tier's class: it is offered, and nothing runs before a yes.
    expect((await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(keyModel)}`, { modelClass: null })).status).toBe(200);
    const asked = await api("POST", `/api/bots/${personal.id}/messages`, { text: "Plan my Saturday." });
    expect(asked.status, JSON.stringify(asked.body)).toBe(409);
    expect(asked.body.error).toContain("choose Use company key");
    expect(ledger().filter(row => row.botId === personal.id)).toEqual([]);
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(claudeModel)}`, { modelClass: null });
  }, 60_000);
});
