// The 2026-10-02 Grok incident through the real server (docs/chibitek/
// engine-tiers.md, "Automatic failover" and "Knowing when an engine is
// back"). Erick's Research bot, pinned to Grok 4.7, ran several tools; then
// Grok's subscription ran out of free usage and said so as a rate limit,
// mid-turn ("Rate limited: API error (status 429 Too Many Requests):
// subscription:free-usage-exhausted: ... Usage resets over a rolling 24-hour
// window ..."). It reached the person as an error chip, nothing failed over,
// nothing rested, and the next two turns did the same.
//
// Now: the turn finishes on the next subscription with nothing shown on any
// surface (no chip, no line, no notice, no notification, no new thread), the
// pin stays, Grok rests to the window's end and is probed silently for room,
// no real turn reaches it while it rests, and the next new turn goes back to
// it the moment a probe finds room, or the minute a stated reset passes.
// Lower-class subscriptions are used before any pay-per-use key, and only
// when nothing at all is free does a turn stop with the one plain line.
//
// Fakes: Grok (the fake ACP agent, switched by a mode file, logging every
// prompt it is sent), Claude (fake CLI) and a pay-per-use API key (an
// OpenAI-compatible engine on a local fixture; Hermes runs Nous only), in a
// disposable home. POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROBE_PROMPT } from "./engine-probe.ts";
import { openSse, type SseRecorder } from "./testing/sse.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");
const KEY_MODEL = "sonar-pro";
// The probe schedule, shortened: the first probe 3 s after the limit, then
// doubling (6 s, 12 s, ...), looked for every 300 ms.
const PROBE_BASE_MS = 3_000;
const DAY = 24 * 60 * 60_000;
const LIMIT_WORDS = /rate limit|free.usage|usage resets|too many requests|\b429\b|upgrade|subscription:|resting/i;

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
    res.end(frame({ content: "hello from the API key" }, "stop") + "data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

posixOnly("Grok free usage exhausted mid-turn (e2e)", () => {
  let child: ChildProcess;
  let keyProvider: Server;
  let home: string;
  let dataDir: string;
  let grokModeFile: string;
  let grokPrompts: string;
  let stderr = "";
  let stream: SseRecorder;
  let grokModel: string;
  let claudeModel: string;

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
  /** Everything a person could see of these messages, on any surface. */
  const shown = (messages: any[]) => JSON.stringify(messages.map((message) => ({ text: message.text, tool: message.tool?.name })));
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);
  const engines = async () => (await api("GET", "/api/engine-tiers")).body;
  const engine = async (instanceId: string) => (await engines()).engines.find((entry: any) => entry.instanceId === instanceId);
  const grokRecord = async () => (await engines()).restHistory.find((record: any) => record.instanceId === "fakeGrok");
  /** The real turns Grok was sent (probes left out). */
  const grokTurns = () => (existsSync(grokPrompts) ? readFileSync(grokPrompts, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string) : [])
    .filter((text) => !text.includes(PROBE_PROMPT));
  const grokProbes = () => (existsSync(grokPrompts) ? readFileSync(grokPrompts, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as string) : [])
    .filter((text) => text.includes(PROBE_PROMPT));
  const classes = (grades: Record<string, string>) => writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: grades }));
  const pinnedResearchBot = async (name: string) => {
    const bot = (await api("POST", "/api/bots", { name, modelSelection: { instanceId: "fakeGrok", model: grokModel } })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "research" });
    expect(patched.status).toBe(200);
    expect(patched.body.bot.enginePin).toBe(true);
    return patched.body.bot;
  };
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [] as any[];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  };
  /** Nothing about the switch reached any connected surface (desktop, iPhone
   * and the VS Code extension all read these frames): no runtime error, no
   * notification, no pay-per-use notice, and nothing from a probe. */
  const assertSilentFrames = (from: number, threadId: string) => {
    const frames = stream.frames.slice(from);
    const runtime = frames.filter((frame) => frame.kind === "runtime").map((frame) => frame.event);
    expect(runtime.filter((event: any) => event.threadId === threadId && event.type === "runtime.error")).toEqual([]);
    expect(runtime.filter((event: any) => String(event.threadId).startsWith("engine-probe-"))).toEqual([]);
    expect(runtime.filter((event: any) => event.threadId === threadId && event.type === "content.delta").map((event: any) => event.delta).join(""))
      .not.toMatch(LIMIT_WORDS);
    // The person hears only what any finished turn says ("<bot> finished",
    // with the reply): no failure, limit or switch notification.
    const notified = frames.filter((frame) => frame.kind === "notify" && JSON.stringify(frame).includes(threadId)).map((frame) => frame.notification);
    expect(notified.filter((notification: any) => notification.kind !== "done")).toEqual([]);
    expect(notified.map((notification: any) => `${notification.title ?? ""} ${notification.body ?? ""}`).join("\n")).not.toMatch(LIMIT_WORDS);
    expect(frames.filter((frame) => frame.kind === "engines.pay_per_use")).toEqual([]);
  };

  beforeAll(async () => {
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    keyProvider = await fakeKeyProvider();
    home = mkdtempSync(join(tmpdir(), "omb-usage-exhausted-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    grokModeFile = join(home, "grok-mode");
    grokPrompts = join(home, "grok-prompts.ndjson");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true },
          environment: { FAKE_ACP_MODE_FILE: grokModeFile, FAKE_ACP_PROMPT_LOG: grokPrompts } },
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeKey: { driver: "openai-compat", displayName: "Pay-per-use key",
          config: { url: `http://127.0.0.1:${(keyProvider.address() as AddressInfo).port}/v1`, apiKeyEnv: "KEY_FIXTURE_KEY", model: KEY_MODEL, provider: "" } },
      },
      // Research's own ladder names only Grok: every other engine is found
      // because it is a subscription the person has, or a key.
      engineTiers: { ladders: { research: [{ engine: "grokAgent", modelClass: "Plata" }] } },
    }));
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_LOCAL_HOSTS: "{}", OMB_ENGINE_PROBE_BASE_MS: String(PROBE_BASE_MS), OMB_ENGINE_PROBE_TICK_MS: "300",
        KEY_FIXTURE_KEY: "synthetic-fixture-key" },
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
    const instances = (await api("GET", "/api/instances")).body.instances;
    grokModel = instances.find((instance: any) => instance.instanceId === "fakeGrok").models.default;
    claudeModel = instances.find((instance: any) => instance.instanceId === "fakeClaude").models.default;
    // Grok and Claude in the same class (Plata); the key too.
    classes({ [grokModel]: "Plata", [claudeModel]: "Plata", [KEY_MODEL]: "Plata" });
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
    keyProvider?.closeAllConnections();
    await new Promise<void>((resolve) => (keyProvider ? keyProvider.close(() => resolve()) : resolve()));
    rmSync(home, { recursive: true, force: true });
  });

  let researchId = "";
  let researchThread = "";

  it("finishes the turn on the next subscription with nothing shown anywhere, rests Grok, keeps the pin, and skips Grok next turn", async () => {
    const bot = await pinnedResearchBot("Research");
    researchId = bot.id;
    researchThread = bot.threadId;
    const tasksBefore = (await getBot(bot.id)).tasks.length;
    const frameMark = stream.frames.length;
    writeFileSync(grokModeFile, "grok-free-usage");
    const startedAt = Date.now();
    const messages = await turn(bot.id, "Research the three vendors.");

    // The partial answer stays, the turn finishes on Claude, no chip, no line.
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["Found three sources so far", "hello from fake claude"]);
    expect(shown(messages)).not.toMatch(LIMIT_WORDS);
    // The tool Grok ran is still there, and every message is in the same thread.
    expect(messages.some((message) => message.kind === "activity" && message.tool?.ok !== false)).toBe(true);
    const after = await getBot(bot.id);
    expect(after.tasks).toHaveLength(tasksBefore);
    // The pin stays: only that turn moved.
    expect(after.enginePin).toBe(true);
    expect(after.modelSelection).toMatchObject({ instanceId: "fakeGrok", model: grokModel });
    expect(after.tasks.find((task: any) => task.threadId === bot.threadId).modelSelection).toMatchObject({ instanceId: "fakeGrok" });

    // Recorded in the turn's details and the rest history only.
    const timeline = await events(bot.threadId);
    const switched = timeline.filter((event: any) => event.type === "turn.engine_failover");
    expect(switched).toEqual([expect.objectContaining({ reason: "usage_limited", from: expect.objectContaining({ instanceId: "fakeGrok" }),
      to: expect.objectContaining({ instanceId: "fakeClaude" }), toClass: "Plata" })]);
    // The inspector keeps what Grok really said.
    expect(timeline.some((event: any) => event.type === "runtime.error" && /free-usage-exhausted/.test(event.message))).toBe(true);
    assertSilentFrames(frameMark, bot.threadId);

    // Grok rests to the rolling window's end, the latest it can be, and is
    // probed sooner; the record says how the end is known.
    const grok = await engine("fakeGrok");
    expect(grok.rest).toMatchObject({ reason: "usage_limited", known: "computed" });
    expect(grok.rest.until).toBeGreaterThan(startedAt + DAY - 60_000);
    expect(grok.rest.until).toBeLessThanOrEqual(Date.now() + DAY);
    expect(await grokRecord()).toMatchObject({ reason: "usage_limited", known: "computed", resetStated: false, model: grokModel,
      resetText: "Usage resets over a rolling 24-hour window" });

    // The next turn skips Grok from the start: no real turn reaches it.
    const sentToGrok = grokTurns().length;
    const next = await turn(bot.id, "And the fourth vendor?");
    expect(errorChips(next)).toEqual([]);
    expect(texts(next)).toEqual(["hello from fake claude"]);
    expect((await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover")).toHaveLength(1);
    expect(grokTurns()).toHaveLength(sentToGrok);
    expect((await getBot(bot.id)).modelSelection).toMatchObject({ instanceId: "fakeGrok" });
  }, 90_000);

  it("probes Grok silently while it rests, backs off while it is still out, and the next new turn goes back to it once a probe finds room", async () => {
    // Still out: the probe finds the same limit and backs off.
    await waitFor(async () => ((await grokRecord())?.probes ?? 0) >= 1, "a probe that finds Grok still out");
    expect((await engine("fakeGrok")).rest).toMatchObject({ known: "computed" });
    expect(grokProbes().length).toBeGreaterThanOrEqual(1);
    const sentToGrok = grokTurns().length;
    const frameMark = stream.frames.length;

    // Room again: the next probe ends the rest at once.
    rmSync(grokModeFile, { force: true });
    await waitFor(async () => (await engine("fakeGrok")).rest === undefined, "a probe to find room", 60_000);
    expect(await grokRecord()).toMatchObject({ endedBy: "probe", known: "probed" });
    // The probes never touched a conversation.
    const bot = await getBot(researchId);
    expect(JSON.stringify(bot.messages)).not.toContain(PROBE_PROMPT);
    expect(grokTurns()).toHaveLength(sentToGrok);

    // The next new turn is on Grok again, with nothing said about it.
    const back = await turn(researchId, "Anything new on the vendors?");
    expect(errorChips(back)).toEqual([]);
    expect(texts(back)).toEqual(["hello from fake acp"]);
    expect(grokTurns()).toHaveLength(sentToGrok + 1);
    expect((await events(researchThread)).filter((event: any) => event.type === "turn.engine_failover")).toHaveLength(1);
    assertSilentFrames(frameMark, researchThread);
  }, 120_000);

  it("uses a lower-class subscription before any pay-per-use key", async () => {
    // Every Claude model is a class below Grok now; the key is in Grok's class.
    const claude = (await api("GET", "/api/instances")).body.instances.find((instance: { instanceId: string }) => instance.instanceId === "fakeClaude");
    classes({ ...Object.fromEntries(claude.models.options.map(({ id }: { id: string }) => [id, "Reposado"])),
      [grokModel]: "Plata", [claudeModel]: "Reposado", [KEY_MODEL]: "Plata" });
    const bot = await pinnedResearchBot("Market research");
    const frameMark = stream.frames.length;
    writeFileSync(grokModeFile, "grok-free-usage");
    const messages = await turn(bot.id, "Size the market.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["Found three sources so far", "hello from fake claude"]);
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover"))
      .toMatchObject({ to: { instanceId: "fakeClaude" }, toClass: "Reposado", droppedClass: true });
    // No key was used, so there is no pay-per-use notice and no key spend.
    expect(ledger().filter((row) => row.threadId === bot.threadId && row.instanceId === "fakeKey")).toEqual([]);
    expect((await engines()).payPerUse ?? []).toEqual([]);
    assertSilentFrames(frameMark, bot.threadId);
    // Hitting the limit again after a rest rests Grok again, a repeat.
    expect(await grokRecord()).toMatchObject({ known: "computed" });
    expect((await engines()).restHistory.filter((record: any) => record.instanceId === "fakeGrok").length).toBeGreaterThanOrEqual(2);
    classes({ [grokModel]: "Plata", [claudeModel]: "Plata", [KEY_MODEL]: "Plata" });
  }, 90_000);

  it("stops with the one plain line only when everything is resting, and sends nothing to a resting engine", async () => {
    // Grok rests from the last test; rest Claude and the key too.
    expect((await engine("fakeGrok")).rest).toBeDefined();
    expect((await api("POST", "/api/engine-tiers/engines/fakeClaude/rest")).status).toBe(200);
    expect((await api("POST", "/api/engine-tiers/engines/fakeKey/rest")).status).toBe(200);
    const sentToGrok = grokTurns().length;
    const before = (await getBot(researchId)).messages.length;
    const refused = await api("POST", `/api/bots/${researchId}/messages`, { text: "Check the vendors again." });
    expect(refused.status).toBe(409);
    expect(refused.body.error).toMatch(/^Every engine this bot can use is resting, so this turn stopped: .+ is resting until \d\d:\d\d/);
    expect((await getBot(researchId)).messages).toHaveLength(before);
    expect(grokTurns()).toHaveLength(sentToGrok);

    // Mid-turn, with nothing left: the one line, never the provider's words.
    await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest");
    writeFileSync(grokModeFile, "grok-free-usage");
    const messages = await turn(researchId, "One more pass on the vendors.");
    const chips = errorChips(messages);
    expect(chips).toHaveLength(1);
    expect(chips[0].tool.name).toMatch(/^error: Every engine this bot can use is resting, so this turn stopped: /);
    expect(shown(messages)).not.toMatch(/free-usage|\b429\b|Too Many Requests|subscription:/);
    for (const instanceId of ["fakeGrok", "fakeClaude", "fakeKey"]) await api("DELETE", `/api/engine-tiers/engines/${instanceId}/rest`);
    rmSync(grokModeFile, { force: true });
  }, 90_000);

  it("rests until an exact stated reset, sends nothing to Grok before it, and goes back to Grok the minute it passes", async () => {
    const bot = await pinnedResearchBot("Vendor desk");
    const resetAt = Math.ceil((Date.now() + 10_000) / 1_000) * 1_000;
    writeFileSync(grokModeFile, `grok-free-usage Usage resets at ${new Date(resetAt).toISOString().replace(".000Z", "Z")}`);
    const frameMark = stream.frames.length;
    const moved = await turn(bot.id, "Brief me on the vendors.");
    expect(errorChips(moved)).toEqual([]);
    expect(texts(moved)).toContain("hello from fake claude");
    const grok = await engine("fakeGrok");
    expect(grok.rest).toMatchObject({ reason: "usage_limited", until: resetAt, known: "stated" });
    expect(grok.rest.nextProbeAt).toBeUndefined();
    expect(await grokRecord()).toMatchObject({ known: "stated", resetStated: true });

    // While it rests: another turn, and Grok is sent nothing.
    const sentToGrok = grokTurns().length;
    const probesBefore = grokProbes().length;
    if (Date.now() < resetAt - 3_000) {
      const meanwhile = await turn(bot.id, "And their pricing?");
      expect(texts(meanwhile)).toEqual(["hello from fake claude"]);
    }
    expect(grokTurns()).toHaveLength(sentToGrok);
    expect(grokProbes()).toHaveLength(probesBefore);

    // The minute passes: the next new turn is on Grok again, silently.
    rmSync(grokModeFile, { force: true });
    await waitFor(() => Date.now() > resetAt + 200, "the stated reset to pass", 30_000);
    expect((await engine("fakeGrok")).rest).toBeUndefined();
    const back = await turn(bot.id, "Anything else?");
    expect(errorChips(back)).toEqual([]);
    expect(texts(back)).toEqual(["hello from fake acp"]);
    expect(grokTurns()).toHaveLength(sentToGrok + 1);
    expect((await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover")).toHaveLength(1);
    assertSilentFrames(frameMark, bot.threadId);
  }, 90_000);
});
