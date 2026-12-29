// Subscription bots through the real server (docs/chibitek/subscription-
// bots.md). Three fake Claude accounts (two company, one personal) and one
// fake ACP agent that is no provider's own engine, first on every ladder so a
// normal bot would take it. Driven through the HTTP API the app uses:
// creation on sign-in, names, idempotency, the pinned model catalog, silent
// failover within the provider only, the stop line, ownership privacy, the
// "Connected via Claude" list per bot and the MDM key. POSIX-gated like the
// other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "subscription-bots-e2e-capability-key-0123456789";
const posixOnly = describe.skipIf(process.platform === "win32");
const LADDER = [{ engine: "customAcp" }, { engine: "claudeAgent" }];

posixOnly("Subscription bots e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let mdmFile: string;
  const mode: Record<string, string> = {};
  const dump: Record<string, string> = {};
  let stderr = "";
  const ids: Record<string, string> = {};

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
  const subscriptionBots = async () => (await bots()).filter((bot) => bot.subscription);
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
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [] as any[];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  };
  // The ledger is appended asynchronously after a turn settles, so a bot can
  // be idle before its row is on disk: wait for the row a check is about.
  const lastRow = (botId: string) => expect.poll(() => ledger().filter((row) => row.botId === botId).at(-1));
  const token = async (botId: string, threadId: string) => {
    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId, threadId }),
    });
    expect(minted.status).toBe(201);
    return { authorization: `Bearer ${((await minted.json()) as { token: string }).token}` };
  };
  /** Describe the engines again: what a sign-in in Settings does. */
  const describeEngines = async () => (await api("GET", "/api/instances")).body.instances as any[];
  const rest = (instanceId: string) => api("POST", `/api/engine-tiers/engines/${instanceId}/rest`);
  const unrest = (instanceId: string) => api("DELETE", `/api/engine-tiers/engines/${instanceId}/rest`);

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-subscription-bots-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    mdmFile = join(home, "managed-prefs.json");
    const claude = (id: string, displayName: string, extra: Record<string, string> = {}) => {
      mode[id] = join(home, `${id}-mode`);
      dump[id] = join(home, `${id}-dump.json`);
      return {
        driver: "claudeAgent", displayName, config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" },
        // Each fake is its own Claude login: without a distinct email the
        // instances read as one account and sameRoute twins them. A free-mail
        // domain keeps the owner-based bot names ("Claude (Company)").
        environment: { FAKE_CLAUDE_MODE_FILE: mode[id], FAKE_CLAUDE_DUMP: dump[id], FAKE_CLAUDE_EMAIL: `${id}@gmail.com`, ...extra },
      };
    };
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        claudeCo: claude("claudeCo", "Claude", {
          FAKE_CLAUDE_MCP_LIST: ["Slack|https://mcp.slack.com/mcp|connected", "Gmail|https://gmail.mcp.claude.com/mcp|connected",
            "filesystem|npx -y server-filesystem /tmp|local"].join("\n"),
        }),
        claudeCo2: claude("claudeCo2", "Claude Backup"),
        claudeMine: claude("claudeMine", "Claude"),
        helper: { driver: "customAcp", displayName: "Helper agent", config: { cli: FAKE_ACP } },
      },
      personal: { engineOwners: { claudeCo: "company", claudeCo2: "company", claudeMine: "personal", helper: "company" }, ownersMigratedAt: 1 },
      // Every tier would take the helper agent first: a subscription bot never does.
      engineTiers: { ladders: { orchestrator: LADDER, engineering: LADDER, research: LADDER, writing: LADDER, routine: LADDER } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY, OMB_TEST_MANAGED_PREFS_FILE: mdmFile,
        // No local-model inject: a live Ollama on the machine running the
        // tests would add ollama:: models that ignore the fakes' rests.
        OMB_TEST_LOCAL_HOSTS: JSON.stringify({ ollama: "http://127.0.0.1:9/v1" }) },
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
      const instances = await describeEngines();
      return ["claudeCo", "claudeCo2", "claudeMine", "helper"].every((id) => instances.find((instance) => instance.instanceId === id)?.models?.default);
    }, "every engine to list a model");
    ids.chibi = (await bots()).find((bot) => bot.builtin === "chibi").id;
  }, 60_000);

  beforeEach(async () => {
    for (const file of Object.values(mode)) rmSync(file, { force: true });
    for (const id of ["claudeCo", "claudeCo2", "claudeMine"]) await unrest(id);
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

  it("makes one bot per signed-in subscription, named for the provider and the account", async () => {
    await waitFor(async () => (await subscriptionBots()).length === 3, "three subscription bots");
    const made = await subscriptionBots();
    const byInstance = Object.fromEntries(made.map((bot) => [bot.subscription.instanceId, bot]));
    expect(byInstance.claudeCo).toMatchObject({ name: "Claude (Company)", subscription: { provider: "claude", owner: "company" }, claudeConnectors: true });
    expect(byInstance.claudeCo2).toMatchObject({ name: "Claude (Backup)", subscription: { provider: "claude", owner: "company" } });
    expect(byInstance.claudeMine).toMatchObject({ name: "Claude (Personal)", personal: true, subscription: { owner: "personal" } });
    // The helper agent is no provider's own engine: no bot.
    expect(made.map((bot) => bot.subscription.instanceId)).not.toContain("helper");
    for (const bot of made) {
      expect(bot.modelSelection.instanceId).toBe(bot.subscription.instanceId);
      // shared/frontier-model-defaults.ts: Anthropic's top Opus at medium effort.
      expect(bot.modelSelection).toMatchObject({ model: "claude-opus-5-5", effort: "medium" });
      expect(bot.enginePin).toBeFalsy();
      expect(bot.builtin).toBeUndefined();
      expect(bot.chiefOfStaff).toBeFalsy();
    }
    ids.co = byInstance.claudeCo.id;
    ids.co2 = byInstance.claudeCo2.id;
    ids.mine = byInstance.claudeMine.id;
    const stored = JSON.parse(readFileSync(join(dataDir, "config.json"), "utf8"));
    expect(stored.subscriptionBots.made).toEqual({ "claudeCo:company": ids.co, "claudeCo2:company": ids.co2, "claudeMine:personal": ids.mine });
    const view = await api("GET", "/api/subscription-bots");
    expect(view.body).toMatchObject({ auto: true, managed: false });
    expect(view.body.bots.map((row: any) => row.state)).toEqual(["ready", "ready", "ready"]);
    // No request makes a subscription bot, or turns a bot into one.
    expect((await api("POST", "/api/bots", { name: "Sneaky", subscription: { instanceId: "claudeCo", provider: "claude", owner: "company" } })).status).toBe(403);
    ids.company = (await api("POST", "/api/bots", { name: "Briefings" })).body.bot.id;
    expect((await api("PATCH", `/api/bots/${ids.company}`, { subscription: { instanceId: "claudeCo", provider: "claude", owner: "company" } })).status).toBe(403);
  });

  it("never makes a second bot for an account: signing in again or describing again changes nothing", async () => {
    for (let i = 0; i < 3; i++) await describeEngines();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await subscriptionBots()).map((bot) => bot.id).toSorted()).toEqual([ids.co, ids.co2, ids.mine].toSorted());
  });

  it("runs on its own Claude account, never the ladder's other engines", async () => {
    const mine = await turn(ids.co, "Summarise the inbox.");
    expect(errorChips(mine)).toEqual([]);
    expect(await threadModel(ids.co)).toMatchObject({ instanceId: "claudeCo" });
    await lastRow(ids.co).toMatchObject({ instanceId: "claudeCo" });
    expect(ledger().filter((row) => row.botId === ids.co).every((row) => row.instanceId === "claudeCo")).toBe(true);
  }, 60_000);

  it("offers only its provider's models: a pick of another engine is refused, another Claude model is not", async () => {
    const helperModel = (await describeEngines()).find((entry) => entry.instanceId === "helper").models.default;
    const refused = await api("PATCH", `/api/bots/${ids.co}/model`, { instanceId: "helper", model: helperModel });
    expect(refused.status).toBe(403);
    expect(refused.body.error).toBe("Claude (Company) runs only on your Claude account. To use another AI, ask Chibi or another bot.");
    expect((await api("PATCH", `/api/bots/${ids.co}`, { modelSelection: { instanceId: "helper", model: helperModel } })).status).toBe(403);
    // The personal account is the other side of the line, even though it is Claude.
    const own = await threadModel(ids.co);
    expect((await api("PATCH", `/api/bots/${ids.co}/model`, { instanceId: "claudeMine", model: own.model })).status).toBe(403);
    const instance = (await describeEngines()).find((entry) => entry.instanceId === "claudeCo");
    const other = instance.models.options.map((option: any) => option.id).find((id: string) => id !== own.model) ?? own.model;
    expect((await api("PATCH", `/api/bots/${ids.co}/model`, { instanceId: "claudeCo", model: other })).status).toBe(200);
    expect(await threadModel(ids.co)).toMatchObject({ instanceId: "claudeCo", model: other });
  });

  it("fails over silently to another account of the same provider and owner, never to another engine", async () => {
    expect((await rest("claudeCo")).status).toBe(200);
    const moved = await turn(ids.co, "What's on my calendar?");
    expect(errorChips(moved)).toEqual([]);
    await lastRow(ids.co).toMatchObject({ instanceId: "claudeCo2" });
    expect(ledger().filter((row) => row.botId === ids.co).some((row) => row.instanceId === "helper" || row.instanceId === "claudeMine")).toBe(false);

    // Mid-turn: claudeCo runs out partway; the same turn moves to claudeCo2.
    await unrest("claudeCo");
    writeFileSync(mode.claudeCo!, "usage-limit");
    const midTurn = await turn(ids.co, "Recap the week.");
    expect(errorChips(midTurn)).toEqual([]);
    await expect.poll(() => ledger().filter((row) => row.botId === ids.co).some((row) => row.failover?.to === "claudeCo2")).toBe(true);
    expect(ledger().filter((row) => row.botId === ids.co).some((row) => row.instanceId === "helper" || row.instanceId === "claudeMine")).toBe(false);
  }, 60_000);

  // 2026-12-16: the quota page as the reply moves a subscription bot to its provider's other account, never to another provider.
  it.each(["quota-page", "quota-page-markdown", "quota-page-after-text"])("moves to its provider's other account when an account sends its quota page (%s)", async (shape) => {
    await unrest("claudeCo");
    writeFileSync(mode.claudeCo!, shape);
    const moved = await turn(ids.co, "Recap the week (" + shape + ").");
    expect(errorChips(moved)).toEqual([]);
    expect(JSON.stringify(moved.map((m) => [m.text, m.tool?.name, m.tool?.output]))).not.toMatch(/usage limit|current quota|limit will reset/i);
    await expect.poll(() => ledger().filter((row) => row.botId === ids.co).some((row) => row.failover?.to === "claudeCo2")).toBe(true);
    expect(ledger().filter((row) => row.botId === ids.co).some((row) => row.instanceId === "helper" || row.instanceId === "claudeMine")).toBe(false);
    rmSync(mode.claudeCo!, { force: true });
    await unrest("claudeCo");
    await unrest("claudeCo2");
  }, 60_000);

  it("uses another company provider when every own account is resting, then returns to its provider", async () => {
    expect((await rest("claudeCo")).status).toBe(200);
    expect((await rest("claudeCo2")).status).toBe(200);
    const ownDefault = (await getBot(ids.co)).modelSelection;
    const continued = await turn(ids.co, "Anything urgent?");
    expect(errorChips(continued)).toEqual([]);
    await lastRow(ids.co).toMatchObject({ instanceId: "helper" });
    expect(ledger().filter((row) => row.botId === ids.co).some((row) => row.instanceId === "claudeMine")).toBe(false);
    expect((await getBot(ids.co)).modelSelection).toEqual(ownDefault);
    const view = await api("GET", "/api/subscription-bots");
    expect(view.body.bots.find((row: any) => row.botId === ids.co)).toMatchObject({ state: "resting" });

    // Its own provider back: the next turn is on Claude again.
    rmSync(mode.claudeCo!, { force: true });
    await unrest("claudeCo");
    await unrest("claudeCo2");
    await turn(ids.co, "Thanks.");
    await lastRow(ids.co).toMatchObject({ instanceId: "claudeCo" });
  }, 60_000);

  it("keeps the personal account's bot under the Private Bot's rules", async () => {
    const mine = await turn(ids.mine, "Plan my Saturday.");
    expect(errorChips(mine)).toEqual([]);
    expect(await threadModel(ids.mine)).toMatchObject({ instanceId: "claudeMine" });
    await lastRow(ids.mine).toMatchObject({ instanceId: "claudeMine" });
    expect(ledger().filter((row) => row.botId === ids.mine).every((row) => row.owner === "personal" && row.instanceId === "claudeMine")).toBe(true);
    // Resting personal account: one line, and no company Claude stands in.
    expect((await rest("claudeMine")).status).toBe(200);
    const refused = await api("POST", `/api/bots/${ids.mine}/messages`, { text: "And Sunday?" });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^Claude \(Personal\) is resting until/);
    await unrest("claudeMine");

    // Chibi sees the company subscription bots, never the personal one.
    const chibiAuth = await token(ids.chibi, (await getBot(ids.chibi)).threadId);
    const roster = (await api("GET", "/api/internal/agents", undefined, chibiAuth)).body.bots.map((bot: any) => bot.id);
    expect(roster).toContain(ids.co);
    expect(roster).not.toContain(ids.mine);
    const asked = await api("POST", "/api/internal/delegate-bot", { toBotId: ids.mine, message: "Take the Intercept report." }, chibiAuth);
    expect(asked.status).toBe(403);
    const mineAuth = await token(ids.mine, (await getBot(ids.mine)).threadId);
    expect((await api("GET", "/api/internal/agents", undefined, mineAuth)).body.bots).toEqual([]);
    expect((await api("PATCH", `/api/bots/${ids.mine}`, { section: "Sales" })).status).toBe(403);
    // The one Personal Bot can still be made beside it.
    const created = await api("POST", "/api/personal-bot", { name: "Sunny" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect((await api("GET", "/api/personal-bot")).body.botId).toBe(created.body.bot.id);
  }, 60_000);

  it("lists the bot's Claude account connectors with its own On/Off, and passes them to the CLI", async () => {
    const listed = await api("GET", `/api/bots/${ids.co}/claude-connectors?fresh=1`);
    expect(listed.status).toBe(200);
    expect(listed.body).toMatchObject({ engine: "claude", enabled: true, appWide: false, restricted: false, state: "ok" });
    expect(listed.body.connectors).toEqual([
      { name: "Slack", state: "connected", on: true },
      { name: "Gmail", state: "connected", on: true },
    ]);
    const saved = await api("PUT", `/api/bots/${ids.co}/claude-connectors`, { off: ["Gmail"] });
    expect(saved.status).toBe(200);
    expect(saved.body.connectors.find((connector: any) => connector.name === "Gmail").on).toBe(false);
    expect((await getBot(ids.co)).claudeConnectorsOff).toEqual(["Gmail"]);
    expect((await api("PUT", `/api/bots/${ids.co}/claude-connectors`, { off: "Gmail" })).status).toBe(400);
    const auth = await token(ids.co, (await getBot(ids.co)).threadId);
    expect((await api("GET", `/api/bots/${ids.co}/claude-connectors`, undefined, auth)).status).toBe(403);

    rmSync(dump.claudeCo!, { force: true });
    expect((await api("POST", `/api/bots/${ids.co}/tasks`, {})).status).toBeLessThan(300);
    const messages = await turn(ids.co, "Any Slack mentions?");
    expect(errorChips(messages)).toEqual([]);
    const argv = JSON.parse(readFileSync(dump.claudeCo!, "utf8")).argv as string[];
    expect(argv).not.toContain("--strict-mcp-config");
    const denied = argv[argv.indexOf("--disallowedTools") + 1]!.split(",");
    expect(denied).toEqual(expect.arrayContaining(["mcp__claude_ai_Gmail", "mcp__filesystem"]));
    expect(denied).not.toContain("mcp__claude_ai_Slack");

    // A bot on another engine has none, with a note.
    const helperModel = (await describeEngines()).find((entry) => entry.instanceId === "helper").models.default;
    const onHelper = (await api("POST", "/api/bots", { name: "Helper bot", modelSelection: { instanceId: "helper", model: helperModel } })).body.bot;
    expect((await api("GET", `/api/bots/${onHelper.id}/claude-connectors`)).body).toMatchObject({ engine: "other", connectors: [] });
  }, 60_000);

  it("follows the MDM key: off makes no new bot; auto makes it again; the old bot stays", async () => {
    writeFileSync(mdmFile, JSON.stringify({ SubscriptionBots: "off" }));
    await api("GET", "/api/personal-bot"); // reads the profile again
    expect((await api("GET", "/api/subscription-bots")).body).toMatchObject({ auto: false, managed: true });
    // claudeCo2 moves to the personal side: with auto off, no bot is made for it there.
    expect((await api("PUT", "/api/engine-owners/claudeCo2", { owner: "personal" })).status).toBe(200);
    await describeEngines();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await subscriptionBots()).length).toBe(3);
    expect((await api("GET", "/api/subscription-bots")).body.bots.find((row: any) => row.botId === ids.co2)).toMatchObject({ state: "moved" });

    writeFileSync(mdmFile, JSON.stringify({ SubscriptionBots: "auto" }));
    await api("GET", "/api/personal-bot");
    await describeEngines();
    await waitFor(async () => (await subscriptionBots()).length === 4, "the personal bot for the moved account");
    const moved = (await subscriptionBots()).find((bot) => bot.subscription.instanceId === "claudeCo2" && bot.subscription.owner === "personal");
    // A name clash takes the account's email before a number (subscriptionBotName).
    expect(moved).toMatchObject({ name: "Claude (Backup, claudeCo2@gmail.com)", personal: true });
    expect(await getBot(ids.co2)).toBeDefined();
    expect((await api("PUT", "/api/engine-owners/claudeCo2", { owner: "company" })).status).toBe(200);
  }, 60_000);

  it("lets the person rename, hide or delete one, and never makes it again", async () => {
    expect((await api("PATCH", `/api/bots/${ids.co2}`, { name: "Backup Claude" })).status).toBe(200);
    expect((await getBot(ids.co2)).name).toBe("Backup Claude");
    expect((await api("PATCH", `/api/bots/${ids.co2}`, { hidden: true })).status).toBe(200);
    expect((await api("DELETE", `/api/bots/${ids.co2}`)).status).toBeLessThan(300);
    await describeEngines();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await subscriptionBots()).map((bot) => bot.subscription.instanceId)).not.toContain(undefined);
    expect((await subscriptionBots()).some((bot) => bot.subscription.instanceId === "claudeCo2" && bot.subscription.owner === "company")).toBe(false);
  });
});
