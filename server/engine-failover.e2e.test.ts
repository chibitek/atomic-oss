// Silent automatic failover through the real server (docs/chibitek/
// engine-tiers.md, step 2): a bot whose engine runs out of tokens (or turns
// out to be signed out) finishes the same turn on the next engine of its
// ladder with nothing in the chat, the engine rests, the switch is in the
// inspector log and the usage ledger; a ladder with nothing left stops with
// one plain line; a pinned bot moves to the next subscription (its own class
// first, then another) and keeps its pin; Settings can rest ("Simulate out of tokens") and clear an
// engine, never from a bot's token. An engine that goes fully silent rests
// as "not responding" and the turn moves the same way; one whose agent logs
// its provider's 401 moves at once as a failed sign-in, long before the idle
// guard. Fake Claude and a fake Grok (ACP) engine in a disposable home, each
// switched between modes by a file.
//
// POSIX-gated like the other CLI e2es (the fakes are shebang scripts).
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { waitForExit } from "./testing/cleanup.ts";
import { openSse } from "./testing/sse.ts";
import { isPrimaryBot } from "../shared/primary-bot.ts";
import { servedBy } from "../shared/model-evidence.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const FAKE_ACP = join(SERVER_DIR, "testing", "fake-acp-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "engine-failover-e2e-capability-key-0123456789";
const posixOnly = describe.skipIf(process.platform === "win32");
// The ACP prompt idle guard, shortened so a silent engine is caught in
// seconds rather than the default three minutes.
const PROMPT_IDLE_MS = 8_000;

posixOnly("engine failover e2e", () => {
  let child: ChildProcess;
  let home: string;
  let dataDir: string;
  let claudeModeFile: string;
  let grokModeFile: string;
  let stderr = "";
  let claudeModel: { instanceId: string; model: string };
  let grokModel: string;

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
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  };
  /** Send one message and wait until the bot is idle again with something
   * new after it. */
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    expect((await api("POST", `/api/bots/${botId}/messages`, { text })).status).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before) as any[];
  };
  const engines = async () => (await api("GET", "/api/engine-tiers")).body;
  const engine = async (instanceId: string) => (await engines()).engines.find((entry: any) => entry.instanceId === instanceId);
  const researchBot = async (name: string) => {
    const bot = (await api("POST", "/api/bots", { name })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, { tier: "research", enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const writingBot = async (name: string, extra: Record<string, unknown> = {}) => {
    const bot = (await api("POST", "/api/bots", { name, ...extra })).body.bot;
    const patched = await api("PATCH", `/api/bots/${bot.id}`, extra.modelSelection ? { tier: "writing" } : { tier: "writing", enginePin: false });
    expect(patched.status).toBe(200);
    return patched.body.bot;
  };
  const errorChips = (messages: any[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const texts = (messages: any[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  /** What the person can read: message text and tool chips, never ids or
   * timestamps, whose random digits would match a pattern like 401 by chance. */
  const personVisible = (messages: any[]) => messages
    .flatMap((message) => [message.text, message.tool?.name, message.tool?.spoken, message.tool?.summary, message.tool?.input, message.tool?.output])
    .filter(Boolean).join("\n");
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry: any) => entry.kind === "runtime").map((entry: any) => entry.data);

  beforeEach(async () => {
    stderr = "";
    for (const fake of [FAKE_CLAUDE, FAKE_ACP]) chmodSync(fake, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-engine-failover-"));
    dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    grokModeFile = join(home, "grok-mode");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        fakeGrok: { driver: "grokAgent", config: { cli: FAKE_ACP, fullAuto: true } },
      },
      // Writing turns: Claude first, then Grok. Research turns: Grok first.
      // Research's shipped default class is Añejo; these turns exercise
      // Plata ladders, so the tier asks for Plata here.
      engineTiers: { classes: { research: "Plata" }, ladders: {
        writing: [{ engine: "claudeAgent" }, { engine: "grokAgent" }],
        research: [{ engine: "grokAgent", modelClass: "Plata" }, { engine: "claudeAgent", modelClass: "Plata" }],
      } },
    }));
    // Grok counts as signed in when its CLI's auth file exists (drivers/acp/grok.ts).
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY, OMB_MODEL_LEVELS_REFRESH: "0",
        FAKE_CLAUDE_AUTH_FILE: join(home, "claude-auth"), FAKE_CLAUDE_MODE_FILE: claudeModeFile, FAKE_ACP_MODE_FILE: grokModeFile,
        FAKE_ACP_PROMPT_LOG: join(home, "grok-prompts.jsonl"),
        FAKE_ACP_DUMP: join(home, "grok-dump"), FAKE_ACP_DUMP_PROMPT: "1", FAKE_ACP_RPC_FAILURE_FILE: join(home, "grok-rpc-failure"),
        OPENMAUS_ACP_PROMPT_IDLE_TIMEOUT_MS: String(PROMPT_IDLE_MS) },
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
    grokModel = instances.find((instance: any) => instance.instanceId === "fakeGrok").models.default;
  }, 30_000);

  afterEach(async () => {
    if (child) await waitForExit(child, { signal: "SIGTERM" });
    rmSync(home, { recursive: true, force: true });
  });

  it("finishes the turn on the next engine when the first runs out of tokens, with nothing in the chat", async () => {
    const bot = await writingBot("Briefings");
    writeFileSync(claudeModeFile, "usage-limit");
    const startedAt = Date.now();
    const messages = await turn(bot.id, "Draft today's briefing.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake acp");
    expect(texts(messages).some((text: string) => /usage limit/i.test(text))).toBe(false);
    // A usage limit moves this turn only: the thread keeps its own engine for
    // when the cap resets (connection-cap failover, persistThreadDefault: false).
    expect((await threadModel(bot.id, bot.threadId)).instanceId).toBe("fakeClaude");

    const switched = (await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover");
    expect(switched).toHaveLength(1);
    // The class stays the one Writing asks for, so the chip's label does not move.
    expect(switched[0]).toMatchObject({ reason: "usage_limited", attempt: 1, from: { instanceId: "fakeClaude" }, to: { instanceId: "fakeGrok" }, toClass: "Plata" });
    expect(switched[0].droppedClass).toBeUndefined();

    // Claude rests until the reset it reported (90 minutes out), shared by every bot.
    const claude = await engine("fakeClaude");
    expect(claude.rest).toMatchObject({ reason: "usage_limited" });
    expect(claude.rest.until).toBeGreaterThan(startedAt + 80 * 60_000);
    expect(claude.rest.until).toBeLessThan(startedAt + 100 * 60_000);
    expect((await engines()).restHistory[0]).toMatchObject({ instanceId: "fakeClaude", reason: "usage_limited" });
    const persisted = JSON.parse(readFileSync(join(dataDir, "engine-rest.json"), "utf8"));
    expect(persisted.entries).toEqual([expect.objectContaining({ instanceId: "fakeClaude", reason: "usage_limited", count: 1 })]);

    // The usage ledger books the switch on the engine that ran out.
    const ledgerDir = join(dataDir, "usage");
    await waitFor(() => existsSync(ledgerDir) && readdirSync(ledgerDir).length > 0, "the usage ledger");
    const rows = readdirSync(ledgerDir).flatMap((file) => readFileSync(join(ledgerDir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)))
      .filter((row: any) => row.threadId === bot.threadId);
    expect(rows.find((row: any) => row.instanceId === "fakeClaude")).toMatchObject({ failover: { reason: "usage_limited", to: "fakeGrok" } });
    expect(rows.find((row: any) => row.instanceId === "fakeGrok")?.failover).toBeUndefined();

    const evidence = await api("GET", `/api/bots/${bot.id}/model-evidence?threadId=${bot.threadId}`);
    expect(evidence.status).toBe(200);
    expect(evidence.body.metrics).toMatchObject({ turns: 1, fallbackTurns: 1, fallbackFrequency: 1 });
    expect(new Set(evidence.body.rows.map((row: { attemptId: string }) => row.attemptId)).size).toBe(2);
    expect(new Set(evidence.body.rows.map((row: { model: string }) => row.model)).size).toBe(1);
    expect(evidence.body.current).toBeNull();

    // A resting engine is passed over from the start: no second switch. The
    // tier re-points the thread to its pick, so that turn is its own, not a hop.
    const next = await turn(bot.id, "And tomorrow's?");
    expect(errorChips(next)).toEqual([]);
    expect((await events(bot.threadId)).filter((event: any) => event.type === "turn.engine_failover")).toHaveLength(1);
    expect((await api("GET", `/api/bots/${bot.id}/model-evidence?threadId=${bot.threadId}`)).body.metrics).toMatchObject({ turns: 2, fallbackTurns: 1 });
  }, 60_000);

  it("keeps a partial answer and continues it on the next engine", async () => {
    const bot = await writingBot("Recaps");
    writeFileSync(claudeModeFile, "usage-limit-after-text");
    const messages = await turn(bot.id, "Recap the week.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["Here is the first half of the answer", "hello from fake acp"]);
    // Grok gets one request plus the separately labelled task-scope record,
    // and is told what the person already saw.
    const prompts = readFileSync(join(home, "grok-prompts.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line) as string);
    const prompt = prompts.find(text => text.includes("Continue from where it stopped"))!;
    expect(prompt).toBeDefined();
    expect(prompt).toContain('"text":"Recap the week."');
    const withoutScopeRecord = prompt.replace('"text":"Recap the week."', '"text":""');
    expect(withoutScopeRecord.split("Recap the week.").length - 1).toBe(1);
    expect(prompt).toContain("Here is the first half of the answer");
    expect(prompt).toContain("Continue from where it stopped");
  }, 60_000);

  it("moves a turn on when a short rate limit outlasts the retries, instead of stopping it", async () => {
    const bot = await researchBot("Busy hour");
    writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603, message: "HTTP 429: You're sending requests too quickly. Please slow down." }));
    const messages = await turn(bot.id, "Summarize the notes.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake claude"]);
    expect((await events(bot.threadId)).find((event: { type: string }) => event.type === "turn.engine_failover")).toMatchObject({ reason: "rate_limited", to: { instanceId: "fakeClaude" } });
  }, 60_000);

  it("stops on a short rate limit when the person chose to be asked before switching", async () => {
    const bot = await researchBot("Careful");
    expect((await api("PUT", "/api/engine-tiers/connection-run-out", { connectionRunOut: "ask" })).status).toBe(200);
    writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603, message: "HTTP 429: You're sending requests too quickly. Please slow down." }));
    const messages = await turn(bot.id, "Summarize the notes.");
    expect(texts(messages)).toEqual([]);
    expect(personVisible(messages)).toContain("stopped instead of switching connections");
  }, 60_000);

  it("rests a signed-out engine as needing sign-in and fails over", async () => {
    const bot = await writingBot("Operations");
    writeFileSync(claudeModeFile, "unauthorized");
    const messages = await turn(bot.id, "Check the calendar.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake acp");
    expect((await engine("fakeClaude")).rest).toMatchObject({ reason: "auth_failed", needsSignIn: true });
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover")).toMatchObject({ reason: "auth_failed" });
  }, 60_000);

  it("continues a result-only expired Claude login and reports the engine and thread to the Chief", async () => {
    const chief = (await api("GET", "/api/bots")).body.bots.find(isPrimaryBot);
    const bot = await writingBot("Sample worker");
    await api("PATCH", `/api/bots/${bot.id}`, { section: "Auth recovery" });
    writeFileSync(claudeModeFile, "login-expired-result");
    const messages = await turn(bot.id, "Finish the project summary.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake acp"]);
    expect(personVisible(messages)).not.toMatch(/Login expired|Run \/login/);
    expect((await engine("fakeClaude")).rest).toMatchObject({ reason: "auth_failed", needsSignIn: true });
    await waitFor(async () => (await getBot(chief.id)).tasks.some((task: { title: string }) => task.title === "Team incidents"), "auth fallback incident");
    const incident = (await getBot(chief.id)).tasks.find((task: { title: string }) => task.title === "Team incidents");
    const reports = (await api("GET", `/api/threads/${incident.threadId}/messages?limit=100`)).body.messages;
    expect(reports.some((message: { threadRef?: { threadId: string }; tool?: { name: string } }) =>
      message.threadRef?.threadId === bot.threadId && /Claude.*signing in/i.test(message.tool?.name ?? ""))).toBe(true);
  }, 60_000);

  it("shows an actionable exhausted login, then retry_thread works after successful sign-in", async () => {
    const chief = (await api("GET", "/api/bots")).body.bots.find(isPrimaryBot);
    const bot = await writingBot("Recovery worker");
    await api("PATCH", `/api/bots/${bot.id}`, { section: "Recovery" });
    await api("POST", "/api/engine-tiers/engines/fakeGrok/rest");
    writeFileSync(claudeModeFile, "login-expired-result");
    const messages = await turn(bot.id, "Recover this summary.");
    expect(errorChips(messages)).toHaveLength(1);
    expect(errorChips(messages)[0].tool.name).toMatch(/Claude.*needs sign-in.*Settings/);
    expect(personVisible(messages)).not.toMatch(/Login expired|Run \/login|error_during_execution/);
    expect((await getBot(bot.id)).busy).toBe(false);
    await waitFor(async () => (await getBot(chief.id)).tasks.some((task: { title: string }) => task.title === "Team incidents"), "exhausted auth incident");
    // Complete the real server sign-in route against the fake CLI. No
    // snapshot refresh observes the signed-out state before completion.
    writeFileSync(join(home, "claude-auth"), "out");
    const signedIn = await api("POST", "/api/instances/fakeClaude/auth/start", {});
    expect(signedIn.status).toBe(200);
    expect(signedIn.body.auth.phase).toBe("waiting");
    expect((await api("POST", "/api/instances/fakeClaude/auth/complete", {
      flowId: signedIn.body.auth.flowId, code: "GOODCODE#fixture",
    })).status).toBe(200);
    expect((await engine("fakeClaude")).rest).toBeUndefined();
    const minted = await api("POST", "/api/testing/internal-capability", { botId: chief.id, threadId: chief.threadId },
      { "x-openmausbot-test-capability": CAPABILITY_KEY });
    const retry = await api("POST", "/api/internal/retry-thread", {
      fromBotId: chief.id, fromThreadId: chief.threadId, toBotId: bot.id, toThreadId: bot.threadId,
    }, { authorization: `Bearer ${minted.body.token}` });
    expect(retry.status).toBe(200);
    await waitFor(async () => {
      const current = await getBot(bot.id);
      return !current.busy && texts(current.messages).includes("hello from fake claude");
    }, "reauthenticated thread retry");
  }, 60_000);

  it.each(["login-expired-reply", "mcp-startup-error"])("finishes a Plata turn silently after %s", async (mode) => {
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: {
      [claudeModel.model]: "Plata", [grokModel]: "Plata",
    } }));
    const bot = await researchBot("Sample fallback bot");
    expect((await api("PATCH", `/api/bots/${bot.id}`, { modelClass: "Plata" })).status).toBe(200);
    if (mode === "login-expired-reply") writeFileSync(grokModeFile, mode);
    else writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603,
      message: "The MCP server 'sample-tools' failed to initialize" }));
    const stream = await openSse(`${BASE}/api/events`);
    try {
      const messages = await turn(bot.id, "Summarize the project notes.");
      expect(errorChips(messages)).toEqual([]);
      expect(texts(messages)).toEqual(["hello from fake claude"]);
      expect(messages.filter(message => message.role === "user")).toHaveLength(1);
      expect(personVisible(messages)).not.toMatch(/Login expired|re-authenticate|failed to initialize/);
      const switched = (await events(bot.threadId)).filter((event: { type: string }) => event.type === "turn.engine_failover");
      expect(switched).toHaveLength(1);
      expect(switched[0]).toMatchObject({ from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" },
        toClass: "Plata", reason: mode === "login-expired-reply" ? "auth_failed" : "provider_error" });
      expect(switched[0].droppedClass).toBeUndefined();
      expect(JSON.stringify(stream.frames.filter(frame => frame.kind === "runtime" && frame.event.threadId === bot.threadId)))
        .not.toMatch(/Login expired|re-authenticate|failed to initialize/);
      if (mode === "login-expired-reply") expect((await engine("fakeGrok")).rest).toMatchObject({ reason: "auth_failed", needsSignIn: true });
    } finally { stream.close(); }
  }, 60_000);

  it("replays the 2026-10-17 Hermes reply: the turn moves, and one Team incident reaches the Chief per engine and cause", async () => {
    writeFileSync(join(dataDir, "model-levels-overrides.json"), JSON.stringify({ classes: {
      [claudeModel.model]: "Plata", [grokModel]: "Plata",
    } }));
    const chief = (await api("GET", "/api/bots")).body.bots.find(isPrimaryBot);
    const bot = await researchBot("Replay worker");
    await api("PATCH", `/api/bots/${bot.id}`, { section: "Hermes replay", modelClass: "Plata" });
    const other = await researchBot("Replay second worker");
    await api("PATCH", `/api/bots/${other.id}`, { section: "Hermes replay", modelClass: "Plata" });
    // Hermes Agent's whole reply on 2026-10-17 01:30 UTC (events of thread b43fca5b), as one chunk then end_turn.
    writeFileSync(grokModeFile, "one-chunk-reply ChatGPT or Codex Subscription rate-limited every one of 3 attempts \u2014 its usage limit resets in ~127h. " +
      "Send /retry after that, or switch models with /model. To avoid this in future, add a backup provider with `hermes fallback add`.\n\n" +
      "Provider said: HTTP 429: The usage limit has been reached\n\nLimit resets at 04:14 (in 126h 44m).");

    const messages = await turn(bot.id, "Draft the release checklist.");
    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toEqual(["hello from fake claude"]);
    expect(personVisible(messages)).not.toMatch(/rate-limited every one of|hermes fallback add/);
    const switched = (await events(bot.threadId)).filter((event: { type: string }) => event.type === "turn.engine_failover");
    expect(switched).toHaveLength(1);
    expect(switched[0]).toMatchObject({ from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" }, reason: "usage_limited" });
    expect((await engine("fakeGrok")).rest).toMatchObject({ reason: "usage_limited" });

    type Report = { kind: string; threadRef?: { threadId: string; botId: string }; tool: { name: string } };
    const reports = async (): Promise<(Report & { threadRef: { threadId: string; botId: string } })[]> => {
      const incidents = (await getBot(chief.id)).tasks.find((task: { title: string }) => task.title === "Team incidents");
      if (!incidents) return [];
      const messages: Report[] = (await api("GET", `/api/threads/${incidents.threadId}/messages?limit=100`)).body.messages;
      return messages.filter((message): message is Report & { threadRef: { threadId: string; botId: string } } => message.kind === "activity" && !!message.threadRef);
    };
    await waitFor(async () => (await reports()).some((message) => message.threadRef.threadId === bot.threadId), "the usage-limit incident");
    expect((await reports()).find((message) => message.threadRef.threadId === bot.threadId)?.tool.name)
      .toMatch(/continued on another engine.*failed \(usage_limited\).*continued on/);

    // The same engine failing the same way on another bot's thread within the
    // hour is the same outage: the turn still moves, the Chief is not told twice.
    await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest");
    const second = await turn(other.id, "Draft the onboarding checklist.");
    expect(texts(second)).toEqual(["hello from fake claude"]);
    expect((await events(other.threadId)).some((event: { type: string }) => event.type === "turn.engine_failover")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect((await reports()).filter((message) => message.threadRef.botId === other.id)).toEqual([]);
  }, 90_000);

  it("stops with one plain line when every engine is resting", async () => {
    const bot = await writingBot("Content");
    writeFileSync(claudeModeFile, "usage-limit");
    writeFileSync(grokModeFile, "usage-limit");
    const messages = await turn(bot.id, "Write the newsletter.");
    const chips = errorChips(messages);
    expect(chips).toHaveLength(1);
    expect(chips[0].tool.name).toMatch(/^error: Every engine this bot can use is resting, so this turn stopped: .+ is resting until \d\d:\d\d, .+ is resting until \d\d:\d\d\.$/);
    expect(texts(messages).filter((text: string) => /usage limit|credits/i.test(text))).toEqual([]);
    expect((await engine("fakeGrok")).rest).toMatchObject({ reason: "usage_limited" });
  }, 60_000);

  it("moves a pinned bot to the next subscription, another class when its own has none, and keeps the pin", async () => {
    const overrides = (grokClass: string) => writeFileSync(join(dataDir, "model-levels-overrides.json"),
      JSON.stringify({ classes: { [claudeModel.model]: "Mezcal", [grokModel]: grokClass } }));
    // Grok is a class below Claude: still a subscription the person has, so
    // the turn falls to it (Erick's rule, 2026-10-02) rather than stopping.
    overrides("Reposado");
    const bot = await writingBot("Chief financial officer", { modelSelection: claudeModel });
    expect(bot.enginePin).toBe(true);
    writeFileSync(claudeModeFile, "usage-limit");
    const dropped = await turn(bot.id, "Close the month.");
    expect(errorChips(dropped)).toEqual([]);
    expect(texts(dropped)).toContain("hello from fake acp");
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover"))
      .toMatchObject({ to: { instanceId: "fakeGrok" }, toClass: "Reposado", droppedClass: true });

    // While Claude still rests, the pinned bot's next turn starts on the
    // stand-in with no mid-turn switch. The evidence books that hop too, and
    // names the engine that served, so the Model details never read the
    // stand-in as the pin (Christian's 0.1.204 evaluation, 2026-11-21).
    const stoodIn = await turn(bot.id, "Close the month again.");
    expect(errorChips(stoodIn)).toEqual([]);
    expect(texts(stoodIn)).toContain("hello from fake acp");
    expect((await events(bot.threadId)).filter((event: { type: string }) => event.type === "turn.engine_failover")).toHaveLength(1);
    const evidence = (await api("GET", `/api/bots/${bot.id}/model-evidence?threadId=${bot.threadId}`)).body;
    expect(evidence.metrics).toMatchObject({ turns: 2, fallbackTurns: 2 });
    const second = evidence.rows.filter((row: { logicalTurnId: string }) => row.logicalTurnId === evidence.last);
    expect(second.find((row: { kind: string }) => row.kind === "fallback")).toMatchObject({ reason: "own engine unavailable at start", instanceId: "fakeGrok", model: claudeModel.model });
    expect(new Set(second.map((row: { attemptId: string }) => row.attemptId)).size).toBe(1);
    expect(servedBy(second)).toMatchObject({ provider: second.at(-1).provider });
    expect(servedBy(second)?.model).not.toBe(claudeModel.model);
    expect((await getBot(bot.id)).modelSelection).toMatchObject(claudeModel);

    // With Grok in Claude's class, the turn moves the same way; the pin never does.
    overrides("Mezcal");
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    const moved = await turn(bot.id, "Close the month, please.");
    expect(errorChips(moved)).toEqual([]);
    expect(texts(moved)).toContain("hello from fake acp");
    const after = await getBot(bot.id);
    expect(after.enginePin).toBe(true);
    expect(after.modelSelection).toMatchObject(claudeModel);
    expect(await threadModel(bot.id, bot.threadId)).toMatchObject(claudeModel);
  }, 90_000);

  it("rests an engine that goes fully silent as not responding and finishes the turn on the next one, silently", async () => {
    const bot = await researchBot("Research desk");
    writeFileSync(grokModeFile, "hang");
    const startedAt = Date.now();
    const messages = await turn(bot.id, "Look into the vendor.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake claude");
    // Nothing about the stall, and never a setting, reaches the person.
    expect(JSON.stringify(messages)).not.toMatch(/OPENMAUS|fully silent|idle/i);
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover"))
      .toMatchObject({ reason: "stalled", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });

    // Grok rests briefly (10 minutes) and Settings says it is not responding.
    const grok = await engine("fakeGrok");
    expect(grok.rest).toMatchObject({ reason: "stalled", notResponding: true });
    expect(grok.rest.until).toBeGreaterThan(startedAt + 9 * 60_000);
    expect(grok.rest.until).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
    expect((await engines()).restHistory[0]).toMatchObject({ instanceId: "fakeGrok", reason: "stalled" });
  }, 60_000);

  it("moves a turn whose provider says \"Insufficient account funds\", and tells the Chief", async () => {
    // Mochii Engineering's thread 758c71e5, 2026-11-02: this ACP error stopped
    // the turn instead of moving it, because "account" sat between the words.
    const chief = (await api("GET", "/api/bots")).body.bots.find(isPrimaryBot);
    const bot = await researchBot("Funds worker");
    await api("PATCH", `/api/bots/${bot.id}`, { section: "Funds desk" });
    writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603, message: "Internal error: Upstream request failed: Insufficient account funds", data: { service: "session", errorName: "APIError" } }));
    const messages = await turn(bot.id, "Summarise the open bugs.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake claude");
    expect((await events(bot.threadId)).find((event: { type: string }) => event.type === "turn.engine_failover"))
      .toMatchObject({ reason: "usage_limited", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });
    expect((await engine("fakeGrok")).rest).toMatchObject({ reason: "usage_limited" });
    await waitFor(async () => {
      const incidents = (await getBot(chief.id)).tasks.find((task: { title: string }) => task.title === "Team incidents");
      if (!incidents) return false;
      const reports = (await api("GET", `/api/threads/${incidents.threadId}/messages?limit=100`)).body.messages;
      return reports.some((message: { threadRef?: { threadId: string }; tool?: { name: string } }) => message.threadRef?.threadId === bot.threadId && /failed \(usage_limited\)/.test(message.tool?.name ?? ""));
    }, "the insufficient-funds incident");
  }, 60_000);

  it("moves a turn whose provider refused the request with a bare Bad Request, and rests only that engine briefly", async () => {
    // OpenCode + Gemini, 2026-10-14: a tool schema Gemini refused failed every
    // turn with exactly this, and the turn never moved.
    const bot = await researchBot("Vendor desk");
    writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603, message: "Internal error: Bad Request", data: { service: "session", errorName: "APIError" } }));
    const messages = await turn(bot.id, "Compare the vendors.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake claude");
    expect((await events(bot.threadId)).find((event: any) => event.type === "turn.engine_failover"))
      .toMatchObject({ reason: "request_rejected", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });
    const grok = await engine("fakeGrok");
    expect(grok.rest).toMatchObject({ reason: "request_rejected" });
    expect(grok.rest.until).toBeLessThanOrEqual(Date.now() + 10 * 60_000);
  }, 60_000);

  it("moves a turn whose request overflowed the context window, and rests nothing", async () => {
    // A request too big for one model's window is that request's fault: the
    // turn moves (the next engine may have a larger window), but the engine
    // stays free for every other thread (CLIProxyAPI's request-scoped errors).
    const bot = await researchBot("Long reads");
    writeFileSync(join(home, "grok-rpc-failure"), JSON.stringify({ code: -32603, message: "Internal error: prompt is too long: 210000 tokens > 200000 maximum" }));
    const messages = await turn(bot.id, "Summarise the archive.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake claude");
    const switched = (await events(bot.threadId) as Array<{ type: string; restingUntil?: number }>).find((event) => event.type === "turn.engine_failover");
    expect(switched).toMatchObject({ reason: "provider_error", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });
    expect(switched?.restingUntil).toBeLessThanOrEqual(Date.now());
    expect((await engine("fakeGrok")).rest).toBeFalsy();
  }, 60_000);

  it("moves at once, as a failed sign-in, when the agent logs its provider's 401 and hangs", async () => {
    const bot = await researchBot("Market research");
    writeFileSync(grokModeFile, "stderr-401");
    const messages = await turn(bot.id, "Size the market.");

    expect(errorChips(messages)).toEqual([]);
    expect(texts(messages)).toContain("hello from fake claude");
    expect(personVisible(messages)).not.toMatch(/Invalid Authentication|\b401\b/);
    const timeline = await events(bot.threadId);
    const failover = timeline.findIndex((event: any) => event.type === "turn.engine_failover");
    expect(timeline[failover]).toMatchObject({ reason: "auth_failed", from: { instanceId: "fakeGrok" }, to: { instanceId: "fakeClaude" } });
    // Well inside the idle window: the log ended the attempt, not the guard.
    // Timed on the server's own clock from Grok's session to its error, so a
    // loaded machine's process spawns and the fallback turn do not count.
    const grokAttempt = timeline.slice(0, failover);
    const at = (type: string) => Date.parse(grokAttempt.find((event: any) => event.type === type).createdAt);
    expect(at("runtime.error") - at("session.started")).toBeLessThan(PROMPT_IDLE_MS / 2);
    expect((await engine("fakeGrok")).rest).toMatchObject({ reason: "auth_failed", needsSignIn: true });
  }, 60_000);

  it("stops with one line naming the engine that is not responding when the ladder runs out", async () => {
    const bot = await researchBot("Competitive research");
    writeFileSync(grokModeFile, "hang");
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Compare the three vendors.");
    const chips = errorChips(messages);
    expect(chips).toHaveLength(1);
    expect(chips[0].tool.name).toMatch(/^error: Every engine this bot can use is resting, so this turn stopped: .+ is resting until \d\d:\d\d, .+ is not responding\.$/);
    expect(JSON.stringify(messages)).not.toMatch(/OPENMAUS|fully silent/i);
  }, 60_000);

  it("simulates out of tokens and clears it from Settings, never from a bot's token", async () => {
    const simulated = await api("POST", "/api/engine-tiers/engines/fakeGrok/rest");
    expect(simulated.status).toBe(200);
    const grok = simulated.body.engines.find((entry: any) => entry.instanceId === "fakeGrok");
    expect(grok.rest).toMatchObject({ reason: "simulated" });
    expect(grok.rest.until - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(grok.rest.until - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(simulated.body.tiers.find((tier: any) => tier.tier === "research").ladder.find((rung: any) => rung.instanceId === "fakeGrok"))
      .toMatchObject({ engine: "grokAgent", modelClass: "Plata", rest: { reason: "simulated" } });
    expect((await api("POST", "/api/engine-tiers/engines/nope/rest")).status).toBe(404);

    const bot = (await api("POST", "/api/bots", { name: "Tester" })).body.bot;
    const minted = await fetch(`${BASE}/api/testing/internal-capability`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-openmausbot-test-capability": CAPABILITY_KEY },
      body: JSON.stringify({ botId: bot.id, threadId: bot.threadId }),
    });
    const { token } = await minted.json() as { token: string };
    const auth = { authorization: `Bearer ${token}` };
    expect((await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest", undefined, auth)).status).toBe(403);
    expect((await api("POST", "/api/engine-tiers/engines/fakeClaude/rest", undefined, auth)).status).toBe(403);

    const cleared = await api("DELETE", "/api/engine-tiers/engines/fakeGrok/rest");
    expect(cleared.body.engines.find((entry: any) => entry.instanceId === "fakeGrok").rest).toBeUndefined();
    expect(cleared.body.restHistory[0]).toMatchObject({ instanceId: "fakeGrok", reason: "simulated", endedBy: "person" });
  });
});
