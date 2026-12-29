// Engine tiers through the real server (docs/chibitek/engine-tiers.md, step
// 1): a bot that is not pinned runs a new turn on the first ready engine of
// its tier's ladder, a pinned bot keeps its model, the rebalance preview and
// apply change only the bots that were ticked, and a bot's own capability
// token cannot change any of it. Fake Claude and a fake Grok (ACP) engine in
// a disposable home.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "engine-tiers-e2e-capability-key-0123456789";
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("engine tiers e2e", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  let claudeModel: { instanceId: string; model: string };

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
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
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-2000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  const settle = (botId: string) => waitFor(async () => {
    const bot = await getBot(botId);
    return !bot.busy && bot.messages.some((message: any) => message.role === "bot" && message.kind === "text" && !(message.text ?? "").startsWith("Hi, I'm"));
  }, "the turn to settle");

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-engine-tiers-"));
    mkdirSync(join(home, ".atomic-app"), { recursive: true });
    // Instance ids other than claude/grok/codex keep this a one-off map: the
    // product fleet (and whatever real CLIs this machine has) stays out.
    writeFileSync(join(home, ".atomic-app", "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
      },
    }));
    // Grok counts as signed in when its CLI's auth file exists (drivers/acp/grok.ts).
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY },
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
    const instances = (await api("GET", "/api/instances")).body.instances;
    claudeModel = { instanceId: "fakeClaude", model: instances.find((instance: any) => instance.instanceId === "fakeClaude").models.default };
  }, 30_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("lists each tier's ladder with the engines' health", async () => {
    const view = (await api("GET", "/api/engine-tiers")).body;
    // Research asks for Añejo (the shipped default); Writing for Plata.
    expect(view.tiers.find((tier: { tier: string }) => tier.tier === "research"))
      .toMatchObject({ custom: false, modelClass: "Añejo", classCustom: false });
    const writing = view.tiers.find((tier: any) => tier.tier === "writing");
    expect(writing).toMatchObject({ custom: false, modelClass: "Plata", classCustom: false });
    // Generated from the classes: Atomic Engine (Auto), then every Plata model, Grok 4.7 among them.
    expect(writing.ladder[0]).toMatchObject({ engine: "atomic-engine", model: "atomic/auto" }); // Atomic Engine (Auto) leads, classless
    expect(writing.ladder.slice(1).every((rung: any) => rung.modelClass === "Plata")).toBe(true);
    expect(writing.ladder.find((rung: any) => rung.instanceId === "fakeGrok"))
      .toMatchObject({ engine: "grokAgent", model: "grok-4.7", instanceId: "fakeGrok", health: "ready", paid: false });
    // After Atomic Engine (Auto) no provider has a reserved rung: Grok 4.7 ranks first in Plata, so its own harness follows and Claude after it.
    expect(writing.ladder[1]).toMatchObject({ engine: "grokAgent", model: "grok-4.7", instanceId: "fakeGrok" });
    expect(writing.ladder.find((rung: any) => rung.engine === "claudeAgent")).toMatchObject({ model: "claude-opus-5", instanceId: "fakeClaude" });
    expect(view.tiers.find((tier: any) => tier.tier === "orchestrator").ladder.slice(0, 2))
      .toMatchObject([{ engine: "atomic-engine", model: "atomic/auto" }, { engine: "claudeAgent" }]);
    expect(view.engines.map((engine: any) => engine.instanceId).sort()).toEqual(["fakeClaude", "fakeGrok"]);
  });

  it("runs an unpinned research bot's new turn on its ladder's first rung, and keeps a pinned bot on its model", async () => {
    const researcher = (await api("POST", "/api/bots", { name: "Research", title: "Research lead" })).body.bot;
    expect(researcher).toMatchObject({ tier: "research", modelSelection: { instanceId: "fakeClaude" } });
    expect(researcher.enginePin).toBeUndefined();
    expect((await api("POST", `/api/bots/${researcher.id}/messages`, { text: "Find this week's news." })).status).toBe(202);
    await settle(researcher.id);
    const used = await threadModel(researcher.id, researcher.threadId);
    expect(used).toEqual({ instanceId: "fakeClaude", model: "claude-haiku-4-5" });
    // The bot's own default is untouched: it is the fallback, not the record.
    expect((await getBot(researcher.id)).modelSelection.instanceId).toBe("fakeClaude");

    const pinned = (await api("POST", "/api/bots", { name: "Research desk", modelSelection: claudeModel })).body.bot;
    expect(pinned).toMatchObject({ tier: "research", enginePin: true });
    expect((await api("POST", `/api/bots/${pinned.id}/messages`, { text: "Scan the market." })).status).toBe(202);
    await settle(pinned.id);
    expect(await threadModel(pinned.id, pinned.threadId)).toEqual(claudeModel);
  }, 60_000);

  it("pins a bot when a person picks its model, and Automatic clears the pin", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Research helper" })).body.bot;
    const picked = await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: claudeModel });
    expect(picked.body.bot.enginePin).toBe(true);
    const automatic = await api("PATCH", `/api/bots/${bot.id}`, { enginePin: false, tier: "writing" });
    expect(automatic.status).toBe(200);
    expect(automatic.body.bot).toMatchObject({ tier: "writing" });
    expect(automatic.body.bot.enginePin).toBeUndefined();
    expect((await api("PATCH", `/api/bots/${bot.id}`, { tier: "bogus" })).status).toBe(400);
  });

  it("previews and applies a rebalance to only the ticked bots, never from a bot's token", async () => {
    const legacy = (await api("POST", "/api/bots", { name: "Grok", title: "News research", modelSelection: claudeModel })).body.bot;
    const untouched = (await api("POST", "/api/bots", { name: "Market research", modelSelection: claudeModel })).body.bot;
    const preview = (await api("GET", "/api/engine-tiers/rebalance")).body.bots;
    const row = preview.find((entry: any) => entry.botId === legacy.id);
    expect(row).toMatchObject({ pinned: true, tier: "research", proposedTier: "research", current: { instanceId: "fakeClaude" },
      proposals: { research: { instanceId: "fakeClaude", model: "claude-haiku-4-5" }, engineering: { instanceId: "fakeGrok" } } }); // Engineering asks for Plata
    // Routine asks for Añejo: Claude's haiku is in that class.
    expect(row.proposals.routine).toMatchObject({ instanceId: "fakeClaude", model: "claude-haiku-4-5" });
    // Chibi is in the preview and orchestrates.
    expect(preview.find((entry: any) => entry.name === "Chibi")).toMatchObject({ tier: "orchestrator" });

    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId: legacy.id, threadId: legacy.threadId }),
    });
    const { token } = await minted.json() as { token: string };
    const fromBot = await api("POST", "/api/engine-tiers/rebalance", { changes: [{ botId: legacy.id, tier: "research", pin: false }] },
      { authorization: `Bearer ${token}` });
    expect(fromBot.status).toBe(403);
    expect((await api("PUT", "/api/engine-tiers/ladders/research", { ladder: null }, { authorization: `Bearer ${token}` })).status).toBe(403);

    const applied = await api("POST", "/api/engine-tiers/rebalance", { changes: [{ botId: legacy.id, tier: "research", pin: false }] });
    expect(applied.body).toEqual({ applied: [legacy.id], skipped: [] });
    const after = await getBot(legacy.id);
    expect(after).toMatchObject({ tier: "research", modelSelection: { instanceId: "fakeClaude", model: "claude-haiku-4-5" } });
    expect(after.enginePin).toBeUndefined();
    expect((await getBot(untouched.id))).toMatchObject({ enginePin: true, modelSelection: claudeModel });
    // Its idle thread followed the old default, so it now follows the ladder.
    expect((await api("POST", `/api/bots/${legacy.id}/messages`, { text: "What changed today?" })).status).toBe(202);
    await settle(legacy.id);
    expect(await threadModel(legacy.id, legacy.threadId)).toEqual({ instanceId: "fakeClaude", model: "claude-haiku-4-5" });

    expect((await api("PUT", "/api/engine-tiers/ladders/routine", { ladder: [{ engine: "qwenAgent" }] })).status).toBe(200);
    const pin = await api("POST", "/api/engine-tiers/rebalance", { changes: [{ botId: untouched.id, tier: "routine", pin: true }] });
    expect(pin.body).toEqual({ applied: [], skipped: [{ botId: untouched.id, reason: "nothing on this tier's ladder is ready" }] });
    expect((await api("PUT", "/api/engine-tiers/ladders/routine", { ladder: null })).status).toBe(200);
    expect((await api("POST", "/api/engine-tiers/rebalance", { changes: [{ botId: untouched.id, tier: "nope", pin: true }] })).status).toBe(400);
  }, 60_000);

  it("changes the class a tier asks for, regenerating its ladder, never from a bot's token", async () => {
    const changed = await api("PUT", "/api/engine-tiers/classes/research", { modelClass: "Mezcal" });
    expect(changed.status).toBe(200);
    const research = changed.body.tiers.find((tier: any) => tier.tier === "research");
    expect(research).toMatchObject({ modelClass: "Mezcal", classCustom: true, custom: false });
    expect(research.ladder[0]).toMatchObject({ engine: "atomic-engine", model: "atomic/auto" }); // Atomic Engine (Auto) leads, classless
    expect(research.ladder.slice(1).every((rung: any) => rung.modelClass === "Mezcal")).toBe(true);
    expect(research.ladder.find((rung: any) => rung.instanceId === "fakeClaude")).toMatchObject({ engine: "claudeAgent", model: "claude-opus-5-5" });
    expect((await api("PUT", "/api/engine-tiers/classes/research", { modelClass: "Gold" })).status).toBe(400);
    expect((await api("PUT", "/api/engine-tiers/classes/nope", { modelClass: "Plata" })).status).toBe(404);
    const bot = (await api("POST", "/api/bots", { name: "Class tester" })).body.bot;
    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId: bot.id, threadId: bot.threadId }),
    });
    const { token } = await minted.json() as { token: string };
    expect((await api("PUT", "/api/engine-tiers/classes/research", { modelClass: null }, { authorization: `Bearer ${token}` })).status).toBe(403);
    expect((await api("POST", "/api/model-levels/refresh", undefined, { authorization: `Bearer ${token}` })).status).toBe(403);
    const reset = await api("PUT", "/api/engine-tiers/classes/research", { modelClass: null });
    expect(reset.body.tiers.find((tier: any) => tier.tier === "research")).toMatchObject({ modelClass: "Añejo", classCustom: false });
  });

  it("edits a ladder and resets it", async () => {
    const edited = await api("PUT", "/api/engine-tiers/ladders/research", { ladder: [{ engine: "claudeAgent" }, { engine: "grokAgent" }] });
    expect(edited.status).toBe(200);
    expect(edited.body.tiers.find((tier: any) => tier.tier === "research")).toMatchObject({ custom: true,
      ladder: [{ engine: "atomic-engine", model: "atomic/auto" }, { engine: "claudeAgent", instanceId: "fakeClaude" }, { engine: "grokAgent", instanceId: "fakeGrok" }] });
    expect((await api("PUT", "/api/engine-tiers/ladders/research", { ladder: [{ engine: "grokAgent" }, { engine: "grokAgent" }] })).status).toBe(400);
    const reset = await api("PUT", "/api/engine-tiers/ladders/research", { ladder: null });
    expect(reset.body.tiers.find((tier: any) => tier.tier === "research").custom).toBe(false);
  });

  it("puts a bot, or one thread, on a model class from the model menu, and runs its turns on that class", async () => {
    const bot = (await api("POST", "/api/bots", { name: "Research analyst", title: "Research lead" })).body.bot;
    const classes = (await api("GET", `/api/bots/${bot.id}/model-classes?threadId=${bot.threadId}`)).body;
    expect(classes).toMatchObject({ tier: "research", tierClass: "Añejo", bot: { kind: "tier" }, thread: { kind: "tier" } });
    expect(classes.options.map((option: any) => option.modelClass)).toEqual(["Mezcal", "Plata", "Reposado", "Añejo"]);
    expect(classes.options[0].selection).toMatchObject({ instanceId: "fakeClaude", model: "claude-opus-5-5" });
    // Plata's first rung is its top-ranked model, whoever makes it.
    expect(classes.options[1].selection).toMatchObject({ instanceId: "fakeGrok", model: "grok-4.7" });

    // Thread and bot default: the bot takes the class and the thread moves now.
    const mezcal = await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Mezcal", updateBotDefault: true });
    expect(mezcal.status).toBe(200);
    expect(mezcal.body.bot.modelClass).toBe("Mezcal");
    expect(mezcal.body.bot.enginePin).toBeUndefined();
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeClaude", model: "claude-opus-5-5" });
    expect((await api("POST", `/api/bots/${bot.id}/messages`, { text: "Summarize today's filings." })).status).toBe(202);
    await settle(bot.id);
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeClaude", model: "claude-opus-5-5" });

    // Only this thread: the bot keeps its class.
    const plata = await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Plata" });
    expect(plata.body.bot.modelClass).toBe("Mezcal");
    expect((await api("GET", `/api/bots/${bot.id}/model-classes?threadId=${bot.threadId}`)).body)
      .toMatchObject({ bot: { kind: "class", modelClass: "Mezcal" }, thread: { kind: "class", modelClass: "Plata" } });
    expect((await threadModel(bot.id, bot.threadId)).instanceId).toBe("fakeGrok");

    // Invalid classes and mixed choices are refused.
    expect((await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Gold" })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}/tasks/${bot.threadId}`, { modelClass: "Plata", modelSelection: claudeModel })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { modelClass: "Plata", enginePin: true })).status).toBe(400);
    expect((await api("PATCH", `/api/bots/${bot.id}`, { modelClass: "anejo" })).status).toBe(400);

    // Automatic clears the class; picking a model pins the bot and clears it too.
    const automatic = await api("PATCH", `/api/bots/${bot.id}`, { modelClass: null });
    expect(automatic.status).toBe(200);
    expect(automatic.body.bot.modelClass).toBeUndefined();
    expect(automatic.body.bot.enginePin).toBeUndefined();
    await api("PATCH", `/api/bots/${bot.id}`, { modelClass: "Reposado" });
    const pinned = await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: claudeModel });
    expect(pinned.body.bot.enginePin).toBe(true);
    expect(pinned.body.bot.modelClass).toBeUndefined();
  }, 60_000);
});
