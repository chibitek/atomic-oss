// The Private Bot through the real server (docs/chibitek/team-room-and-
// personal-bot.md, section 1). Two fake engines: "company Claude" (the fake
// Claude CLI) and "personal ChatGPT" (a fake ACP agent the person marks
// Personal). Every hard rule is driven through the HTTP API the app uses:
// the owner migration, creation, turn start, silent failover, manual picks,
// delegation, the usage ledger and the MDM key. POSIX-gated like the other
// CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { PERSONAL_BOT_REFUSALS } from "../shared/personal-bot.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "personal-bot-e2e-capability-key-0123456789abcdef";
const posixOnly = describe.skipIf(process.platform === "win32");


posixOnly("Private Bot e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let mdmFile: string;
  let claudeModeFile: string;
  let chatgptModeFile: string;
  let stderr = "";
  let personalId = "";
  let companyId = "";
  let chibiId = "";

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
  const getBot = async (id: string) => (await bots()).find((bot) => bot.id === id);
  const threadModel = async (botId: string) => {
    const bot = await getBot(botId);
    return bot.tasks.find((task: any) => task.threadId === bot.threadId).modelSelection;
  };
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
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
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [] as any[];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  };
  const token = async (botId: string, threadId: string) => {
    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId, threadId }),
    });
    expect(minted.status).toBe(201);
    return { authorization: `Bearer ${((await minted.json()) as { token: string }).token}` };
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-personal-bot-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    mdmFile = join(home, "managed-prefs.json");
    claudeModeFile = join(home, "claude-mode");
    chatgptModeFile = join(home, "chatgpt-mode");
    // No `personal` section: the accounts predate owners, so the migration runs.
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      features: { claudeUserMcp: true },
      instances: {
        fakeClaude: { driver: "claudeAgent", displayName: "Claude (company)", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        personalChatGPT: { driver: "customAcp", displayName: "ChatGPT (personal)", config: { cli: FAKE_ACP },
          environment: { FAKE_ACP_MODE_FILE: chatgptModeFile } },
      },
      // Writing turns: Claude first, then the ChatGPT agent.
      engineTiers: { ladders: { writing: [{ engine: "claudeAgent" }, { engine: "customAcp" }] } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY,
        OMB_TEST_MANAGED_PREFS_FILE: mdmFile, FAKE_CLAUDE_MODE_FILE: claudeModeFile,
        FAKE_CLAUDE_DUMP: join(home, "turn.json"), FAKE_CLAUDE_TEXT_DUMP: join(home, "text.json"),
        FAKE_CLAUDE_PROMPTS: join(home, "prompts.jsonl") },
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
      return ["fakeClaude", "personalChatGPT"].every((id) => instances.find((instance) => instance.instanceId === id)?.models?.default);
    }, "both engines to list a model");
    chibiId = (await bots()).find((bot) => bot.builtin === "chibi").id;
  }, 60_000);

  beforeEach(() => {
    rmSync(claudeModeFile, { force: true });
    rmSync(chatgptModeFile, { force: true });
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

  it("migrates every existing account to Company, then lets the person mark one Personal (never a bot)", async () => {
    const stored = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    expect(stored.personal.engineOwners).toMatchObject({ fakeClaude: "company", personalChatGPT: "company" });
    expect(stored.personal.ownersMigratedAt).toBeGreaterThan(0);
    // Credentials and instance settings are untouched by the tag.
    expect(stored.instances.personalChatGPT).toEqual({ driver: "customAcp", displayName: "ChatGPT (personal)", config: { cli: FAKE_ACP },
      environment: { FAKE_ACP_MODE_FILE: chatgptModeFile } });
    const owners = (await api("GET", "/api/engine-owners")).body.owners as any[];
    expect(owners.filter((row) => ["fakeClaude", "personalChatGPT"].includes(row.instanceId)))
      .toEqual([{ instanceId: "fakeClaude", owner: "company", locked: false }, { instanceId: "personalChatGPT", owner: "company", locked: false }]);

    // Creation works before anyone has assigned a personal provider.
    const companyModel = (await api("GET", "/api/instances")).body.instances.find((entry: any) => entry.instanceId === "fakeClaude").models.default;
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(companyModel)}`, { modelClass: "Plata" });
    const defaultBot = (await api("POST", "/api/personal-bot", { name: "Sample Private Bot" })).body.bot;
    expect(defaultBot.enginePin).not.toBe(true);
    expect(errorChips(await turn(defaultBot.id, "Start without a personal provider."))).toEqual([]);
    expect((await api("DELETE", `/api/bots/${defaultBot.id}`)).status).toBe(200);

    const auth = await token(chibiId, (await getBot(chibiId)).threadId);
    expect((await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "personal" }, auth)).status).toBe(403);
    const tagged = await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "personal" });
    expect(tagged.status).toBe(200);
    expect(tagged.body.owners.find((row: any) => row.instanceId === "personalChatGPT")).toMatchObject({ owner: "personal" });
    expect((await api("PUT", "/api/engine-owners/nope", { owner: "personal" })).status).toBe(404);
    expect((await api("PUT", "/api/engine-owners/fakeClaude", { owner: "boss" })).status).toBe(400);
  });

  it("creates one Private Bot, never named Chibi, on the person's own account", async () => {
    const before = await api("GET", "/api/personal-bot");
    expect(before.body).toEqual({
      allowed: true, managed: false, useLocalModels: false, readWorkMemory: true,
      chibiLink: true, chibiLinkAllowed: true, chibiLinkManaged: false, personalAccounts: 1,
      subscriptionAccounts: before.body.subscriptionAccounts, availableAccounts: before.body.availableAccounts,
    });
    expect((await api("POST", "/api/personal-bot", { name: "Chibi" })).status).toBe(400);
    expect((await api("POST", "/api/bots", { name: "Sneaky", personal: true })).status).toBe(403);

    const created = await api("POST", "/api/personal-bot", { name: "Sunny", soul: "Help me plan my own week.", color: "coral" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    personalId = created.body.bot.id;
    expect(created.body.bot).toMatchObject({ name: "Sunny", personal: true, accounts: [], mcpServers: [], peers: [] });
    expect(created.body.bot.chiefOfStaff).toBeUndefined();
    expect(created.body.bot.modelSelection.instanceId).toBe("personalChatGPT");
    expect(created.body.view).toMatchObject({ allowed: true, botId: personalId });
    expect((await api("POST", "/api/personal-bot", { name: "Second" })).status).toBe(409);
    // Its identity is the person's to edit, within the rules.
    expect((await api("PATCH", `/api/bots/${personalId}`, { name: "Sunshine" })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${personalId}`, { name: "chibi" })).status).toBe(403);
    expect((await api("PATCH", `/api/bots/${personalId}`, { chiefOfStaff: true })).status).toBe(403);
    expect((await api("POST", "/api/primary-bot/move", { botId: personalId })).status).toBe(403);

    const company = (await api("POST", "/api/bots", { name: "Briefings" })).body.bot;
    companyId = company.id;
    expect((await api("PATCH", `/api/bots/${companyId}`, { tier: "writing", enginePin: false })).status).toBe(200);
  });

  it("tells the Private Bot it can reach Chibi while the link is on, and points to Share with Chibi when it is off", async () => {
    const linked = JSON.stringify((await api("GET", `/api/bots/${personalId}/system-prompt`)).body);
    expect(linked).toContain("You can talk with Chibi");
    expect(linked).toContain("Share with Chibi");
    expect(linked).not.toContain("do not look for a bot, call list_bots or ask for ids");
    const chibi = JSON.stringify((await api("GET", `/api/bots/${chibiId}/system-prompt`)).body);
    expect(chibi).toContain(`this person's Private Bot, Sunshine [id: ${personalId}]`);
    const work = JSON.stringify((await api("GET", `/api/bots/${companyId}/system-prompt`)).body);
    expect(work).not.toContain("You are this person's Private Bot");
    expect(work).not.toContain(personalId);

    expect((await api("PUT", "/api/personal-bot/settings", { chibiLink: false })).body).toMatchObject({ chibiLink: false });
    const walled = JSON.stringify((await api("GET", `/api/bots/${personalId}/system-prompt`)).body);
    expect(walled).toContain("Share with Chibi");
    expect(walled).toContain("do not look for a bot, call list_bots or ask for ids");
    expect(JSON.stringify((await api("GET", `/api/bots/${chibiId}/system-prompt`)).body)).not.toContain(personalId);
    expect((await api("PUT", "/api/personal-bot/settings", { chibiLink: true })).body).toMatchObject({ chibiLink: true });
  });

  it("runs a Private Bot turn on personal ChatGPT and a company bot turn on company Claude, and marks personal usage", async () => {
    const mine = await turn(personalId, "Plan my Saturday.");
    expect(errorChips(mine)).toEqual([]);
    expect(texts(mine)).toEqual(["hello from fake acp"]);
    expect(await threadModel(personalId)).toMatchObject({ instanceId: "personalChatGPT" });

    const theirs = await turn(companyId, "Draft today's briefing.");
    expect(errorChips(theirs)).toEqual([]);
    expect(await threadModel(companyId)).toMatchObject({ instanceId: "fakeClaude" });

    await waitFor(() => ledger().some((row) => row.botId === personalId) && ledger().some((row) => row.botId === companyId), "both ledger rows");
    const rows = ledger();
    expect(rows.filter((row) => row.botId === personalId).every((row) => row.owner === "personal" && row.instanceId === "personalChatGPT")).toBe(true);
    expect(rows.filter((row) => row.botId === companyId).every((row) => row.owner === undefined && row.instanceId === "fakeClaude")).toBe(true);
    const day = new Date().toISOString().slice(0, 10);
    const companyReport = await api("GET", `/api/usage?from=${day}&to=${day}&groupBy=bot&owner=company`);
    expect(companyReport.status).toBe(200);
    expect(companyReport.body.groups.map((group: any) => group.key)).not.toContain(`bot:${personalId}`);
    expect(companyReport.body.groups.map((group: any) => group.key)).toContain(`bot:${companyId}`);
    const everything = await api("GET", `/api/usage?from=${day}&to=${day}&groupBy=bot`);
    expect(everything.body.groups.map((group: any) => group.key)).toContain(`bot:${personalId}`);
  }, 60_000);

  it("allows company compute picks, and personal accounts on company bots too: the tag is a label (Erick, 2026-10-24)", async () => {
    const claudeModel = (await threadModel(companyId)).model;
    const chatgptModel = (await threadModel(personalId)).model;
    const toCompany = await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "fakeClaude", model: claudeModel });
    expect(toCompany.status).toBe(200);
    await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "personalChatGPT", model: chatgptModel });
    const toPersonal = await api("PATCH", `/api/bots/${companyId}/model`, { instanceId: "personalChatGPT", model: chatgptModel });
    expect(toPersonal.status, JSON.stringify(toPersonal.body)).toBe(200);
    expect(await threadModel(companyId)).toMatchObject({ instanceId: "personalChatGPT" });
    const pinned = await api("POST", "/api/bots", { name: "Pinned", modelSelection: { instanceId: "personalChatGPT", model: chatgptModel } });
    expect(pinned.status, JSON.stringify(pinned.body)).toBe(201);
    expect((await api("DELETE", `/api/bots/${pinned.body.bot.id}`)).status).toBe(200);
    // Back where the later tests expect it.
    expect((await api("PATCH", `/api/bots/${companyId}/model`, { instanceId: "fakeClaude", model: claudeModel })).status).toBe(200);
    expect(await threadModel(personalId)).toMatchObject({ instanceId: "personalChatGPT" });
    expect(await threadModel(companyId)).toMatchObject({ instanceId: "fakeClaude" });

    // Rebalance never lists the Private Bot.
    const preview = await api("GET", "/api/engine-tiers/rebalance");
    expect(preview.status).toBe(200);
    expect(preview.body.bots.map((row: any) => row.botId)).not.toContain(personalId);
    const applied = await api("POST", "/api/engine-tiers/rebalance", { changes: [{ botId: personalId, tier: "writing", pin: true }] });
    expect(applied.body.skipped).toEqual([{ botId: personalId, reason: "no such bot" }]);
  });

  it("runs company Plata with no personal account, then prefers the personal account again", async () => {
    await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "company" });
    const model = (await threadModel(companyId)).model;
    expect((await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Plata" })).status).toBe(200);
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
    const messages = await turn(personalId, "Continue my original private request.");
    expect(errorChips(messages)).toEqual([]);
    expect(messages.some((message) => message.card)).toBe(false);
    const dispatch = JSON.parse(readFileSync(join(home, "turn.json"), "utf8"));
    expect(dispatch.argv).toContain("--strict-mcp-config");
    for (const modelClass of ["Reposado", "Añejo"]) {
      await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass });
      const lower = await turn(personalId, `Use company ${modelClass}.`);
      expect(errorChips(lower)).toEqual([]);
      expect(lower.some((message) => message.card)).toBe(false);
    }
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Plata" });
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)?.instanceId).toBe("fakeClaude");
    await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "personal" });
    await turn(personalId, "Prefer my own subscription.");
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)?.instanceId).toBe("personalChatGPT");
  }, 60_000);

  it("uses company Plata on turn-start and mid-turn personal exhaustion", async () => {
    await api("POST", "/api/engine-tiers/engines/personalChatGPT/rest");
    expect(errorChips(await turn(personalId, "What's on my list?"))).toEqual([]);
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)?.instanceId).toBe("fakeClaude");
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
    writeFileSync(chatgptModeFile, "usage-limit");
    expect(errorChips(await turn(personalId, "Summarise my notes."))).toEqual([]);
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)?.instanceId).toBe("fakeClaude");
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
  }, 60_000);

  // 2026-12-16: the quota page as the reply (plain, markdown head, after a tool) moves the Private Bot's
  // turn exactly as a structured usage limit does, and none of it reaches the chat.
  it.each(["quota-page-reply", "quota-page-markdown", "quota-page-after-tool"])("moves the Private Bot's turn off an own account that sends its quota page (%s)", async (mode) => {
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
    writeFileSync(chatgptModeFile, mode);
    const messages = await turn(personalId, "Summarise my notes (" + mode + ").");
    expect(errorChips(messages)).toEqual([]);
    expect(JSON.stringify(messages.map((m) => [m.text, m.tool?.name, m.tool?.output]))).not.toMatch(/usage limit|current quota|limit will reset/i);
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)?.instanceId).toBe("fakeClaude");
    await waitFor(() => ledger().some((row) => row.botId === personalId && row.failover?.reason === "usage_limited"), "the failover's usage row");
    writeFileSync(chatgptModeFile, "");
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
  }, 60_000);

  it("prefers Plata in a premium-first company ladder, but confirms an explicit premium pick", async () => {
    const premium = "claude-opus-5-5";
    const lower = "claude-sonnet-5";
    await api("PUT", `/api/model-levels/overrides/${premium}`, { modelClass: "Mezcal" });
    await api("PUT", `/api/model-levels/overrides/${lower}`, { modelClass: "Plata" });
    await api("PUT", "/api/engine-tiers/ladders/writing", { ladder: [
      { engine: "fakeClaude", model: premium }, { engine: "fakeClaude", model: lower },
    ] });
    await api("POST", "/api/engine-tiers/engines/personalChatGPT/rest");
    await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "fakeClaude", model: premium });
    const before = (await getBot(personalId)).messages.length;
    expect((await api("POST", `/api/bots/${personalId}/messages`, { text: "Use my explicit premium selection." })).status).toBe(202);
    await waitFor(async () => (await getBot(personalId)).messages.slice(before).some((m: any) => m.card?.tool === "company_model_cost"), "explicit premium card");
    const card = (await getBot(personalId)).messages.slice(before).find((m: any) => m.card?.tool === "company_model_cost");
    await api("POST", `/api/bots/${personalId}/respond`, { requestId: card.card.requestId, behavior: "deny" });
    await waitFor(async () => !(await getBot(personalId)).busy, "premium denial");
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
    const automatic = await turn(personalId, "Choose the company model automatically.");
    expect(errorChips(automatic)).toEqual([]);
    expect(automatic.some((m: any) => m.card)).toBe(false);
    expect(await threadModel(personalId)).toMatchObject({ instanceId: "fakeClaude", model: lower });
    // A generic rung must not restore the premium model left on the thread.
    await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "fakeClaude", model: premium });
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
    await api("PUT", "/api/engine-tiers/ladders/writing", { ladder: [{ engine: "fakeClaude" }] });
    const generic = await turn(personalId, "Use the default lower model.");
    expect(generic.some((m: any) => m.card)).toBe(false);
    expect(await threadModel(personalId)).toMatchObject({ model: lower });
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
    await api("PUT", "/api/engine-tiers/ladders/writing", { ladder: [{ engine: "claudeAgent" }, { engine: "customAcp" }] });
  }, 60_000);

  it("requires consent for an unscored company model in Mezcal, but honors an explicit lower grade", async () => {
    const instance = (await api("GET", "/api/instances")).body.instances.find((entry: any) => entry.instanceId === "personalChatGPT");
    const model = instance.models.default;
    const report = (await api("GET", "/api/model-levels")).body;
    const unscored = report.models.find((entry: any) => entry.runs.some((run: any) => run.driverKind === "customAcp" && run.model === model));
    expect(unscored.modelClass).toMatchObject({ modelClass: "Añejo", source: "default" });
    await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "company" });
    await api("PUT", "/api/engine-tiers/classes/writing", { modelClass: "Mezcal" });
    await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "personalChatGPT", model });
    const before = (await getBot(personalId)).messages.length;
    expect((await api("POST", `/api/bots/${personalId}/messages`, { text: "Use the unscored company model." })).status).toBe(202);
    await waitFor(async () => (await getBot(personalId)).messages.slice(before).some((m: any) => m.card?.tool === "company_model_cost"), "unscored Mezcal card");
    const card = (await getBot(personalId)).messages.slice(before).find((m: any) => m.card?.tool === "company_model_cost");
    await api("POST", `/api/bots/${personalId}/respond`, { requestId: card.card.requestId, behavior: "deny" });
    await waitFor(async () => !(await getBot(personalId)).busy, "unscored denial");
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(unscored.id)}`, { modelClass: "Plata" });
    const lower = await turn(personalId, "Use the explicitly graded company model.");
    expect(errorChips(lower)).toEqual([]);
    expect(lower.some((m: any) => m.card)).toBe(false);
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(unscored.id)}`, { modelClass: null });
    await api("PUT", "/api/engine-tiers/classes/writing", { modelClass: "Plata" });
    await api("PUT", "/api/engine-owners/personalChatGPT", { owner: "personal" });
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
  }, 60_000);

  // A Mezcal company model the person picks themselves still asks first, once per attempt.
  it("confirms an explicitly picked company Mezcal, continues the same request, and never dispatches after denial or Stop", async () => {
    const model = (await threadModel(companyId)).model;
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Mezcal" });
    await api("PATCH", `/api/bots/${personalId}/model`, { instanceId: "fakeClaude", model });
    for (const decision of ["allow", "deny", "stop"]) {
      const before = (await getBot(personalId)).messages.length;
      const rows = ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude").length;
      const original = `Original private request: ${decision}`;
      expect((await api("POST", `/api/bots/${personalId}/messages`, { text: original })).status).toBe(202);
      await waitFor(async () => (await getBot(personalId)).messages.slice(before).some((m: any) => m.card?.tool === "company_model_cost"), "company-cost card");
      expect(ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude")).toHaveLength(rows);
      const card = (await getBot(personalId)).messages.slice(before).find((m: any) => m.card?.tool === "company_model_cost");
      await api("POST", `/api/bots/${companyId}/respond`, { requestId: card.card.requestId, behavior: "allow" });
      expect((await getBot(personalId)).messages.find((m: any) => m.id === card.id).card.answered).toBeUndefined();
      if (decision === "stop") await api("POST", `/api/bots/${personalId}/interrupt`);
      else expect((await api("POST", `/api/bots/${personalId}/respond`, { requestId: card.card.requestId, behavior: decision })).status).toBe(200);
      await waitFor(async () => !(await getBot(personalId)).busy, "confirmed or denied turn");
      const messages = (await getBot(personalId)).messages.slice(before);
      expect(messages.filter((m: any) => m.role === "user").map((m: any) => m.text)).toEqual([original]);
      if (decision === "allow") {
        expect(texts(messages).length).toBeGreaterThan(0);
        expect(readFileSync(join(home, "prompts.jsonl"), "utf8")).toContain(original);
      }
      else {
        expect(texts(messages)).toEqual([]);
        expect(readFileSync(join(home, "prompts.jsonl"), "utf8")).not.toContain(original);
      }
    }
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Plata" });
  }, 60_000);

  // Erick, 2026-12-16: "no stopping of work or notifications when it falls back". An automatic fallback never
  // asks and never lands on a company Mezcal model; it goes on to company Plata or lower without a card.
  it("never asks or pauses when its own account runs out: company Plata takes the same turn, a company Mezcal is not chosen for it", async () => {
    const model = (await threadModel(companyId)).model;
    await api("PATCH", `/api/bots/${personalId}`, { tier: "writing", enginePin: false });
    const cardsIn = (messages: { card?: { tool?: string }; kind?: string }[]) => messages.filter((m) => m.card?.tool === "company_model_cost" || m.kind === "options");
    // Company Plata, personal account resting at turn start and failing mid-turn: no card, the turn completes on company Claude.
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Plata" });
    for (const how of ["resting", "mid-turn limit", "quota page", "quota page after a tool"]) {
      await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
      if (how === "resting") await api("POST", "/api/engine-tiers/engines/personalChatGPT/rest");
      else writeFileSync(chatgptModeFile, how === "mid-turn limit" ? "usage-limit" : how === "quota page" ? "quota-page-reply" : "quota-page-after-tool");
      const before = (await getBot(personalId)).messages.length;
      const rows = ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude").length;
      const messages = await turn(personalId, "Keep going (" + how + ").");
      expect(errorChips(messages), how).toEqual([]);
      expect(cardsIn(messages), how).toEqual([]);
      expect(texts(messages).length, how).toBeGreaterThan(0);
      // The usage row lands just after the reply settles.
      await waitFor(() => ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude").length > rows, `company Claude's usage row (${how})`);
      expect(before).toBeGreaterThan(0);
      writeFileSync(chatgptModeFile, "");
    }
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
    // Company Mezcal only: automatic placement does not choose it (that would need the company-cost confirmation).
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Mezcal" });
    await api("POST", "/api/engine-tiers/engines/personalChatGPT/rest");
    const rows = ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude").length;
    const before = (await getBot(personalId)).messages.length;
    await api("POST", `/api/bots/${personalId}/messages`, { text: "Automatic, company Mezcal only." });
    await waitFor(async () => !(await getBot(personalId)).busy, "the automatic turn to settle");
    expect(cardsIn((await getBot(personalId)).messages.slice(before))).toEqual([]);
    expect(ledger().filter((row) => row.botId === personalId && row.instanceId === "fakeClaude")).toHaveLength(rows);
    await api("DELETE", "/api/engine-tiers/engines/personalChatGPT/rest");
    await api("PUT", `/api/model-levels/overrides/${encodeURIComponent(model)}`, { modelClass: "Plata" });
  }, 90_000);

  it("fails a company bot over onto personal ChatGPT: Personal is a label, not a wall (Erick, 2026-10-24)", async () => {
    const claudeModel = (await threadModel(companyId)).model;
    writeFileSync(claudeModeFile, "usage-limit");
    try {
      const messages = await turn(companyId, "Recap the week.");
      expect(errorChips(messages)).toEqual([]);
      await waitFor(() => ledger().some((row) => row.botId === companyId && row.instanceId === "personalChatGPT"), "personal ChatGPT's usage row for the company bot");
      // A company bot's usage stays company usage, whichever account ran it.
      expect(ledger().filter((row) => row.botId === companyId).every((row) => row.owner === undefined)).toBe(true);
    } finally {
      rmSync(claudeModeFile, { force: true });
      await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
      await api("PATCH", `/api/bots/${companyId}/model`, { instanceId: "fakeClaude", model: claudeModel });
    }
  }, 60_000);

  it("links the Private Bot and Chibi only: ask_bot both ways on each bot's own engine, every other bot walled off", async () => {
    const auditRows = () => {
      const dir = join(dataDir, "admin-activity");
      if (!existsSync(dir)) return [] as any[];
      return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
        .filter((row) => row.action === "visibility.private-chibi-link");
    };
    let chibiAuth = await token(chibiId, (await getBot(chibiId)).threadId);
    const roster = await api("GET", "/api/internal/agents", undefined, chibiAuth);
    expect(roster.status).toBe(200);
    expect(roster.body.bots.map((bot: any) => bot.id)).toEqual(expect.arrayContaining([personalId, companyId]));
    // Chibi sees its name and id, never its persona or model.
    const listed = roster.body.bots.find((bot: any) => bot.id === personalId);
    expect(listed).toMatchObject({ name: "Sunshine", title: "This person's Private Bot" });
    expect(listed.model).toBeUndefined();
    expect(JSON.stringify(listed)).not.toContain("plan my own week");

    // Chibi asks; the Private Bot answers on the person's own ChatGPT.
    const privateRows = ledger().filter((row) => row.botId === personalId).length;
    const asked = await api("POST", "/api/internal/ask-bot", { toBotId: personalId, message: "Is the person free this afternoon?" }, chibiAuth);
    expect(asked.status, JSON.stringify(asked.body)).toBe(200);
    expect(asked.body).toMatchObject({ botName: "Sunshine", text: "hello from fake acp" });
    // A row from an earlier turn can still land after privateRows was read, so
    // wait for the linked turn's own row, not just for the count to move.
    await waitFor(() => ledger().filter((row) => row.botId === personalId).length > privateRows, "the Private Bot's linked turn in the ledger");
    await expect.poll(() => ledger().filter((row) => row.botId === personalId).at(-1)).toMatchObject({ instanceId: "personalChatGPT", owner: "personal" });

    // The Private Bot sees Chibi and no one else; it asks Chibi, which answers on company Claude.
    const personalAuth = await token(personalId, (await getBot(personalId)).threadId);
    expect((await api("GET", "/api/internal/agents", undefined, personalAuth)).body.bots.map((bot: any) => bot.id)).toEqual([chibiId]);
    // It never spawns bots, teams or rooms, whatever it calls (Erick, 2026-10-24).
    for (const [path, body] of [
      ["/api/internal/create-bot", { name: "Helper", role: "Helper", instructions: "Help." }],
      ["/api/internal/bot-interview", { purpose: "assistant" }],
      ["/api/internal/team-setup-requests", { plan: {} }],
      ["/api/internal/create-room", { name: "Side room", member_bot_ids: [chibiId] }],
    ] as const) {
      const refused = await api("POST", path, body, personalAuth);
      expect(refused.status, path).toBe(403);
      expect(refused.body.error).toBe(PERSONAL_BOT_REFUSALS.noSpawn);
    }
    expect((await api("GET", "/api/internal/team-setup-catalog", undefined, personalAuth)).status).toBe(403);
    expect((await bots()).map((bot) => bot.name)).not.toContain("Helper");
    const chibiRows = ledger().filter((row) => row.botId === chibiId).length;
    const back = await api("POST", "/api/internal/ask-bot", { toBotId: "Chibi", message: "When is stand-up?" }, personalAuth);
    expect(back.status, JSON.stringify(back.body)).toBe(200);
    expect(back.body.botName).toBe("Chibi");
    await waitFor(() => ledger().filter((row) => row.botId === chibiId).length > chibiRows, "Chibi's linked turn in the ledger");
    const chibiRow = ledger().filter((row) => row.botId === chibiId).at(-1);
    // Chibi may run on any account (the owner tag is a label); its usage is never personal.
    expect(["fakeClaude", "personalChatGPT"]).toContain(chibiRow.instanceId);
    expect(chibiRow.owner).toBeUndefined();

    // Chibi's answer was a turn in its own thread, which ended that thread's
    // earlier tool access: mint Chibi's again for the checks below.
    chibiAuth = await token(chibiId, (await getBot(chibiId)).threadId);

    // Every other company bot stays walled off, both ways.
    for (const path of ["/api/internal/ask-bot", "/api/internal/delegate-bot"]) {
      const refused = await api("POST", path, { toBotId: companyId, message: "Do this for me." }, personalAuth);
      expect(refused.status, `${path} ${JSON.stringify(refused.body)}`).toBe(403);
    }
    const companyAuth = await token(companyId, (await getBot(companyId)).threadId);
    expect((await api("GET", "/api/internal/agents", undefined, companyAuth)).body.bots.map((bot: any) => bot.id)).not.toContain(personalId);
    for (const path of ["/api/internal/ask-bot", "/api/internal/delegate-bot"]) {
      const refused = await api("POST", path, { toBotId: personalId, message: "What did the person say?" }, companyAuth);
      expect(refused.status, `${path} ${JSON.stringify(refused.body)}`).toBe(403);
    }
    // Nor can a person wire it up as a peer.
    expect((await api("PATCH", `/api/bots/${companyId}`, { peers: [personalId] })).status).toBe(403);
    expect((await api("PATCH", `/api/bots/${personalId}`, { peers: [companyId] })).status).toBe(403);
    expect((await api("PATCH", `/api/bots/${chibiId}`, { peers: [personalId] })).status).toBe(403);

    // A routine for the other bot never crosses the link.
    const routine = await api("POST", "/api/internal/routine-requests", {
      fromBotId: chibiId, fromThreadId: (await getBot(chibiId)).threadId, action: "create", forBotId: personalId,
      routine: { name: "Private check", prompt: "Check in", schedule: { kind: "daily", time: "09:00" } },
    }, chibiAuth);
    expect(routine.status, JSON.stringify(routine.body)).toBe(403);
    expect(routine.body.error).toMatch(/can talk only with Chibi/);

    // Audited, ids and counts only.
    const rows = auditRows();
    expect(rows.map((row) => row.after.direction)).toEqual(["chibi-to-private", "private-to-chibi"]);
    expect(rows[0].after).toMatchObject({ tool: "ask_bot", fromBotId: chibiId, toBotId: personalId, characters: "Is the person free this afternoon?".length });
    expect(JSON.stringify(rows)).not.toContain("free this afternoon");
    expect(JSON.stringify(rows)).not.toContain("hello from fake acp");

    // Turned off: the full wall again, and nothing more is audited.
    expect((await api("PUT", "/api/personal-bot/settings", { chibiLink: false })).status).toBe(200);
    expect((await api("GET", "/api/internal/agents", undefined, chibiAuth)).body.bots.map((bot: any) => bot.id)).not.toContain(personalId);
    expect((await api("GET", "/api/internal/agents", undefined, personalAuth)).body.bots).toEqual([]);
    for (const path of ["/api/internal/ask-bot", "/api/internal/delegate-bot"]) {
      expect((await api("POST", path, { toBotId: personalId, message: "Still there?" }, chibiAuth)).status).toBe(403);
      expect((await api("POST", path, { toBotId: chibiId, message: "Still there?" }, personalAuth)).status).toBe(403);
    }
    expect(auditRows()).toHaveLength(2);
    expect((await api("PUT", "/api/personal-bot/settings", { chibiLink: true })).status).toBe(200);

    // MDM PrivateBotChibiLink: disabled wins over the person's switch.
    writeFileSync(mdmFile, JSON.stringify({ PrivateBotChibiLink: "disabled" }));
    try {
      expect((await api("GET", "/api/personal-bot")).body).toMatchObject({ allowed: true, chibiLink: true, chibiLinkAllowed: false, chibiLinkManaged: true });
      expect((await api("PUT", "/api/personal-bot/settings", { chibiLink: true })).status).toBe(403);
      expect((await api("POST", "/api/internal/delegate-bot", { toBotId: personalId, message: "Still there?" }, chibiAuth)).status).toBe(403);
    } finally {
      writeFileSync(mdmFile, JSON.stringify({}));
      expect((await api("GET", "/api/personal-bot")).body).toMatchObject({ chibiLinkAllowed: true });
    }
  }, 90_000);

  it("keeps running a pinned company bot on an account later marked Personal (Erick, 2026-10-24)", async () => {
    const claudeModel = (await threadModel(companyId)).model;
    const pinned = (await api("POST", "/api/bots", { name: "Pinned writer", modelSelection: { instanceId: "fakeClaude", model: claudeModel } })).body.bot;
    expect(pinned.enginePin).toBe(true);
    expect((await api("PUT", "/api/engine-owners/fakeClaude", { owner: "personal" })).status).toBe(200);
    try {
      const messages = await turn(pinned.id, "Write the memo.");
      expect(errorChips(messages)).toEqual([]);
      await waitFor(() => ledger().some((row) => row.botId === pinned.id && row.instanceId === "fakeClaude"), "the pinned bot's usage row");
    } finally {
      expect((await api("PUT", "/api/engine-owners/fakeClaude", { owner: "company" })).status).toBe(200);
    }
    const messages = await turn(pinned.id, "Write the memo.");
    expect(errorChips(messages)).toEqual([]);
    expect(await threadModel(pinned.id)).toMatchObject({ instanceId: "fakeClaude" });
  }, 60_000);

  it("hides the Private Bot, without deleting it, while MDM says PersonalBot: disabled", async () => {
    writeFileSync(mdmFile, JSON.stringify({ PersonalBot: "disabled" }));
    const view = await api("GET", "/api/personal-bot");
    expect(view.body).toMatchObject({ allowed: false, managed: true });
    expect(view.body.botId).toBeUndefined();
    expect((await bots()).map((bot) => bot.id)).not.toContain(personalId);
    expect((await api("POST", `/api/bots/${personalId}/messages`, { text: "hello?" })).status).toBe(404);
    expect((await api("POST", "/api/personal-bot", { name: "Another" })).status).toBe(403);
    // Still on disk, untouched.
    const stored = JSON.parse(readFileSync(join(dataDir, "bots.json"), "utf8")) as any[];
    expect(stored.find((bot) => bot.id === personalId)).toMatchObject({ personal: true, name: "Sunshine" });
    // Nothing of it can be shared with Chibi while it is off.
    const chibiThreads = (await getBot(chibiId)).tasks.length;
    const shared = await api("POST", "/api/personal-bot/share-to-chibi", { threadId: stored.find((bot) => bot.id === personalId).threadId });
    expect(shared).toEqual({ status: 403, body: { error: "Your organization has turned off the Private Bot on this Mac." } });
    expect((await getBot(chibiId)).tasks.length).toBe(chibiThreads);

    writeFileSync(mdmFile, JSON.stringify({ PersonalBot: "allowed" }));
    expect((await api("GET", "/api/personal-bot")).body).toMatchObject({ allowed: true, managed: true, botId: personalId });
    expect((await bots()).map((bot) => bot.id)).toContain(personalId);
  });
});
