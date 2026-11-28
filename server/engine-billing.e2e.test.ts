// Billing through the real server (docs/chibitek/engine-tiers.md,
// "Automatic failover" and "Pay-per-use notice"). The 2026-09-30 incident: an
// unpinned Research bot's turn ran on Hermes, whose provider had no balance,
// and Hermes answered with the provider's HTTP 402 as ordinary reply text and
// ended the turn as a success. Now that reply is held and read as a usage
// limit: the turn finishes on the next flat plan with nothing about billing
// in the chat, only that provider rests, and the ledger books the switch.
// And the one thing about billing a person hears of: when every subscription
// that could serve a turn is resting, Atomic stops before a pay-per-use key
// unless stored approval allows it (Keep going, or a keep-going policy) and
// the app is told once per episode (never the chat); pausing pay-per-use
// stops turns with one plain line until a subscription is back.
//
// Fakes: Claude (fake CLI), a flat-plan engine (a custom ACP engine),
// Hermes (the fake ACP agent, advertising MiMo from Nous Portal, a plan) and
// a pay-per-use API key (an OpenAI-compatible engine on a local fixture, as a
// Perplexity key is; Hermes runs Nous only), in a disposable home.
// POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { openSse, type SseRecorder } from "./testing/sse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const DEEPINFRA_MIMO = "deepinfra:XiaomiMiMo/MiMo-V2.6-Pro";
const NOUS_MIMO = "nous:xiaomi/mimo-v2.6-pro";
const KEY_MODEL = "sonar-pro";
const KEY_REPLY = "hello from the API key";

posixOnly("engine billing e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let hermesModeFile: string;
  let stderr = "";
  let stream: SseRecorder;
  let keyRequests = 0;
  const keyUpstream = createServer(async (req, res) => {
    if (req.url?.endsWith("/models")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: KEY_MODEL }] }));
      return;
    }
    for await (const _chunk of req) { /* drain */ }
    keyRequests++;
    const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame({ content: KEY_REPLY }, "stop") + "data: [DONE]\n\n");
  });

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
  const tieredBot = async (name: string, tier: string) => {
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier, enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const engines = async () => (await api("GET", "/api/engine-tiers")).body;
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  const BILLING_WORDS = /billing|credits|balance|\b402\b|top-up|pay-per-use|deepinfra/i;
  /** Everything the chat shows: replies, and each chip's name and output. */
  const shown = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind !== "digest")
    .map((message) => [message.text, message.tool?.name, message.tool?.output].filter(Boolean).join(" ")).join("\n");

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    await new Promise<void>((resolve) => keyUpstream.listen(0, "127.0.0.1", resolve));
    const keyPort = (keyUpstream.address() as AddressInfo).port;
    home = mkdtempSync(join(tmpdir(), "omb-engine-billing-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    hermesModeFile = join(home, "hermes-mode");
    // Hermes lists its catalog when its own config names a hosted provider.
    const hermesHome = join(home, "hermes-home");
    mkdirSync(hermesHome, { recursive: true });
    writeFileSync(join(hermesHome, "config.yaml"), "model:\n  provider: nous\n  default: xiaomi/mimo-v2.6-pro\n");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeFlat: { driver: "customAcp", displayName: "Flat plan", config: { cli: FAKE_ACP } },
        fakeHermes: {
          driver: "hermesAgent", config: { cli: FAKE_ACP },
          environment: {
            HERMES_HOME: hermesHome, FAKE_ACP_MODE_FILE: hermesModeFile,
            // DeepInfra's copy first: the old "first id containing the rung's model" took it.
            FAKE_ACP_SESSION_MODELS: `${DEEPINFRA_MIMO}|DeepInfra · MiMo V2.6 Pro,${NOUS_MIMO}|Nous · MiMo V2.6 Pro`,
          },
        },
        fakeKey: { driver: "openai-compat", displayName: "Pay-per-use key",
          config: { url: `http://127.0.0.1:${keyPort}/v1`, apiKeyEnv: "KEY_FIXTURE_KEY", model: KEY_MODEL, provider: "" } },
      },
      engineTiers: {
        // Research defaults to Añejo. These rungs are Plata, so the tier class
        // must match; otherwise failover correctly skips the Plata flat plan as
        // a class mismatch (reproduced on Dev_Erick d1dc30e9).
        classes: { research: "Plata" },
        ladders: {
        // The incident's ladder: MiMo on Hermes, then another flat plan.
        research: [{ engine: "hermesAgent", model: "mimo-v2.6-pro", modelClass: "Plata" }, { engine: "customAcp", modelClass: "Plata" }],
        // Writing: two subscriptions, and a pay-per-use API key.
        writing: [{ engine: "claudeAgent" }, { engine: "customAcp" }, { engine: "fakeKey" }],
      } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", KEY_FIXTURE_KEY: "synthetic-fixture-key" },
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
      const hermes = (await api("GET", "/api/instances")).body.instances.find((instance: any) => instance.instanceId === "fakeHermes");
      return Boolean(hermes?.models?.options?.some((option: any) => option.id === NOUS_MIMO));
    }, "Hermes to list its catalog");
    stream = await openSse(`${BASE}/api/events`);
  }, 60_000);

  afterAll(async () => {
    stream?.close();
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    keyUpstream.closeAllConnections();
    await new Promise<void>((resolve) => keyUpstream.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  });

  it("finishes the turn on the next flat plan when Hermes answers with its provider's 402, with nothing about billing in the chat", async () => {
    const bot = await tieredBot("Research", "research");
    writeFileSync(hermesModeFile, "billing-reply");
    const messages = await turn(bot.id, "What changed in the MiMo release?").finally(() => rmSync(hermesModeFile, { force: true }));

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake acp"]);
    expect(shown(messages)).not.toMatch(BILLING_WORDS);
    // The ladder took Nous Portal's copy of MiMo, never DeepInfra's. A
    // usage-limited switch is not persisted as the thread default, so a later
    // turn can return to Hermes when that plan is usable again.
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeHermes", model: NOUS_MIMO });
    const switched = (await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover");
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ reason: "usage_limited", from: { instanceId: "fakeHermes", model: NOUS_MIMO }, to: { instanceId: "fakeFlat" } });

    // Only that provider rests: Hermes itself is not resting.
    const view = await engines();
    expect(view.engines.find((entry: any) => entry.instanceId === "fakeHermes").rest).toBeUndefined();
    expect(view.restHistory[0]).toMatchObject({ instanceId: "fakeHermes", scope: "nous", reason: "usage_limited" });
    const persisted = JSON.parse(readFileSync(join(dataDir, "engine-rest.json"), "utf8"));
    expect(persisted.entries).toEqual([expect.objectContaining({ instanceId: "fakeHermes", scope: "nous", reason: "usage_limited" })]);

    // The ledger books the switch on the engine that ran out.
    const ledgerDir = join(dataDir, "usage");
    await waitFor(() => existsSync(ledgerDir) && readdirSync(ledgerDir).length > 0, "the usage ledger");
    const rows = readdirSync(ledgerDir).flatMap((file) => readFileSync(join(ledgerDir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
      .filter((row: any) => row.threadId === bot.threadId);
    expect(rows.find((row: any) => row.instanceId === "fakeHermes")).toMatchObject({ failover: { reason: "usage_limited", to: "fakeFlat" } });

    // A flat plan took over: nothing to announce about pay-per-use.
    expect(view.payPerUse ?? []).toEqual([]);
    expect(stream.frames.filter((frame) => frame.kind === "engines.pay_per_use")).toEqual([]);
  }, 60_000);

  it("stops before a pay-per-use key when every subscription is resting, until Keep going", async () => {
    expect((await api("POST", "/api/engine-tiers/engines/fakeClaude/rest")).status).toBe(200);
    expect((await api("POST", "/api/engine-tiers/engines/fakeFlat/rest")).status).toBe(200);
    const first = await tieredBot("Briefings", "writing");
    const second = await tieredBot("Recaps", "writing");

    const before = (await getBot(first.id)).messages.length;
    const refused = await api("POST", `/api/bots/${first.id}/messages`, { text: "Draft today's briefing." });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/pay-per-use API key|nothing was charged|Keep going/);
    expect((await getBot(first.id)).messages).toHaveLength(before);
    expect(await threadModel(first.id, first.threadId)).not.toMatchObject({ instanceId: "fakeKey" });
    expect(keyRequests).toBe(0);

    const waiting = stream.frames.filter((frame) => frame.kind === "engines.pay_per_use");
    expect(waiting.length).toBeGreaterThanOrEqual(1);
    expect((await engines()).payPerUse[0].turns ?? 0).toBe(0);
    expect((await api("POST", "/api/engine-tiers/pay-per-use/keep-going")).status).toBe(200);

    const one = await turn(first.id, "Draft today's briefing.");
    const two = await turn(second.id, "Recap the week.");
    for (const messages of [one, two]) {
      expect(errorChips(messages)).toEqual([]);
      expect(texts(messages)).toEqual([KEY_REPLY]);
      expect(shown(messages)).not.toMatch(BILLING_WORDS);
    }
    expect(await threadModel(first.id, first.threadId)).toEqual({ instanceId: "fakeKey", model: KEY_MODEL });
    expect(await threadModel(second.id, second.threadId)).toEqual({ instanceId: "fakeKey", model: KEY_MODEL });

    const view = await engines();
    const claudeBack = view.engines.find((entry: any) => entry.instanceId === "fakeClaude").rest.until;
    expect(view.payPerUse).toHaveLength(1);
    expect(view.payPerUse[0]).toMatchObject({ turns: 2, resumesAt: claudeBack });
    expect(view.payPerUse[0].endedAt).toBeUndefined();
  }, 60_000);

  it("pauses pay-per-use until a subscription is back: turns stop with one plain line, then the episode ends when one is free", async () => {
    const paused = await api("POST", "/api/engine-tiers/pay-per-use/pause");
    expect(paused.status).toBe(200);
    const episode = paused.body.payPerUse[0];
    expect(episode.pausedUntil).toBe(episode.resumesAt);
    expect(stream.frames.filter((frame) => frame.kind === "engines.pay_per_use").at(-1).episode).toMatchObject({ pausedUntil: episode.resumesAt });

    const bot = await tieredBot("Content", "writing");
    const before = (await getBot(bot.id)).messages.length;
    const spent = keyRequests;
    const refused = await api("POST", `/api/bots/${bot.id}/messages`, { text: "Write the newsletter." });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^Pay-per-use is paused until \d\d:\d\d, when a subscription is back, so this turn stopped\.$/);
    // Nothing ran, and nothing was spent.
    expect((await getBot(bot.id)).messages).toHaveLength(before);
    expect(await threadModel(bot.id, bot.threadId)).not.toMatchObject({ instanceId: "fakeKey" });

    // A subscription is back: the next turn runs on it, and the episode ends.
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    const messages = await turn(bot.id, "Write the newsletter.");
    expect(errorChips(messages)).toEqual([]);
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject({ instanceId: "fakeClaude" });
    expect(keyRequests).toBe(spent);
    const ended = stream.frames.filter((frame) => frame.kind === "engines.pay_per_use").at(-1).episode;
    expect(ended).toMatchObject({ id: episode.id });
    expect(ended.endedAt).toBeGreaterThan(0);
    expect((await engines()).payPerUse[0].endedAt).toBe(ended.endedAt);
  }, 60_000);
});
