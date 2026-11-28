// Free models in Auto, end to end through the real server
// (docs/specs/free-models-in-auto): a subscription engine that is out of
// funds hands the turn to a free-tier account whenever "Include free models
// in Auto" is on. A turn that lands on the free band says "free" on the
// engine and files a Team incident with the Chief; with the setting off the
// turn stops with the existing plain line. A free turn keeps the same memory
// and context as every other turn. Fake Claude plus a free-tier OpenAI-compatible
// account served by a local fixture, in a disposable home.
//
// POSIX-gated like the other CLI e2es (the fake Claude is a shebang script).
import { spawn, type ChildProcess } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const FREE_REPLY = "Hello from the free model.";
const posixOnly = describe.skipIf(process.platform === "win32");

type Message = { role?: string; kind?: string; text?: string; tool?: { ok?: boolean; name?: string } };
type Bot = { id: string; threadId: string; busy: boolean; clientData?: boolean; messages: Message[];
  tasks: Array<{ title: string; threadId: string; modelSelection: { instanceId: string } }> };
type RuntimeEvent = { type?: string; to?: { label?: string } };
/** The one loose shape of every API response this test reads. */
type ApiBody = { bots: Bot[]; bot: Bot; includeFree?: boolean; messages: Message[]; entries: Array<{ kind: string; data: RuntimeEvent }> };
type ChatRequest = { messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function?: { name?: string } }> };

posixOnly("free models fallback e2e", () => {
  let child: ChildProcess;
  let home: string;
  let claudeModeFile: string;
  let stderr = "";
  let freeRequests = 0;
  const freeBodies: ChatRequest[] = [];
  let claudeDump = "";
  const upstream = createServer(async (req, res) => {
    if (req.url?.endsWith("/models")) {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ data: [{ id: "free-fixture" }] }));
      return;
    }
    let raw = "";
    for await (const chunk of req) raw += chunk;
    freeRequests++;
    freeBodies.push(JSON.parse(raw) as ChatRequest);
    const frame = (delta: unknown, finish: string | null) => `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.end(frame({ content: FREE_REPLY }, "stop") + "data: [DONE]\n\n");
  });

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
  const turn = async (botId: string, text: string) => {
    const before = (await getBot(botId)).messages.length;
    expect((await api("POST", `/api/bots/${botId}/messages`, { text })).status).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.length > before + 1;
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before);
  };
  const texts = (messages: Message[]) => messages.filter((message) => message.role === "bot" && message.kind === "text").map((message) => message.text);
  const errorChips = (messages: Message[]) => messages.filter((message) => message.kind === "activity" && message.tool?.ok === false);
  const events = async (threadId: string) =>
    (await api("GET", `/api/threads/${threadId}/events?limit=500`)).body.entries.filter((entry) => entry.kind === "runtime").map((entry) => entry.data);
  /** A writing bot in its own section with its own Chief. clientData is
   * left at its default unless the test says otherwise. */
  const team = async (section: string, clientData?: boolean) => {
    const make = async (name: string) => {
      const bot = (await api("POST", "/api/bots", { name })).body.bot;
      expect((await api("PATCH", `/api/bots/${bot.id}`, { tier: "writing", enginePin: false, section })).status).toBe(200);
      return bot;
    };
    const chief = await make(`${section} Chief`);
    await api("PATCH", `/api/bots/${chief.id}`, { chiefOfStaff: true });
    const bot = await make(`${section} writer`);
    if (clientData !== undefined) expect((await api("PATCH", `/api/bots/${bot.id}`, { clientData })).status).toBe(200);
    return { chief, bot: await getBot(bot.id) };
  };
  const incidentChips = async (chiefId: string) => {
    const incidents = (await getBot(chiefId)).tasks.find((task) => task.title === "Team incidents");
    if (!incidents) return [];
    return (await api("GET", `/api/threads/${incidents.threadId}/messages?limit=100`)).body.messages
      .map((message) => message.tool?.name ?? "").filter(Boolean);
  };
  const includeFree = async (on: boolean) => {
    const res = await api("PUT", "/api/engine-tiers/include-free", { includeFree: on });
    expect(res.status, JSON.stringify(res.body) + stderr.slice(-2000)).toBe(200);
  };

  beforeAll(async () => {
    chmodSync(FAKE_CLAUDE, 0o755);
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("fixture provider address missing");
    home = mkdtempSync(join(tmpdir(), "omb-free-fallback-"));
    const dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    claudeModeFile = join(home, "claude-mode");
    claudeDump = join(home, "claude-dump.json");
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: {
        fakeClaude: { driver: "claudeAgent", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } },
        // The free-tier Groq account, pointed at the local fixture.
        freeGroq: { driver: "openai-compat", account: "groqFree",
          config: { url: `http://127.0.0.1:${address.port}/v1`, apiKeyEnv: "FREE_FIXTURE_KEY", model: "free-fixture", provider: "" } },
      },
      engineTiers: { ladders: { writing: [{ engine: "claudeAgent" }] } },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", FREE_FIXTURE_KEY: "synthetic-fixture-key",
        FAKE_CLAUDE_AUTH_FILE: join(home, "claude-auth"), FAKE_CLAUDE_MODE_FILE: claudeModeFile, FAKE_CLAUDE_DUMP: claudeDump },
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
  }, 30_000);

  beforeEach(async () => {
    rmSync(claudeModeFile, { force: true });
    await api("DELETE", "/api/engine-tiers/engines/fakeClaude/rest");
    await includeFree(false);
    freeRequests = 0;
  });

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    upstream.closeAllConnections();
    await new Promise<void>((resolve) => upstream.close(() => resolve()));
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("is off by default: an out-of-funds turn stops with the plain line and never reaches the free engine", async () => {
    expect((await api("GET", "/api/engine-tiers")).body.includeFree).toBeFalsy();
    const { bot } = await team("Default", false);
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Draft the weekly update.");
    expect(errorChips(messages)).toHaveLength(1);
    expect(texts(messages)).not.toContain(FREE_REPLY);
    expect(freeRequests).toBe(0);
  }, 60_000);

  it("with the setting on, finishes the turn on the free engine, labels it free and files a Team incident", async () => {
    await includeFree(true);
    const { chief, bot } = await team("Free", false);
    writeFileSync(claudeModeFile, "usage-limit");

    // Failover: Claude runs out mid-turn and the same turn finishes free.
    const moved = await turn(bot.id, "Draft the weekly update.");
    expect(errorChips(moved)).toEqual([]);
    expect(texts(moved)).toContain(FREE_REPLY);
    // A usage limit moves this turn only: the thread keeps its own engine for
    // when the cap resets (connection-cap failover, persistThreadDefault: false).
    expect((await getBot(bot.id)).tasks.find((task) => task.threadId === bot.threadId)!.modelSelection.instanceId).toBe("fakeClaude");
    const switched = (await events(bot.threadId)).find((event) => event.type === "turn.engine_failover")!;
    expect(switched).toMatchObject({ from: { instanceId: "fakeClaude" }, to: { instanceId: "freeGroq" } });
    expect(switched.to?.label).toMatch(/· free$/);
    await waitFor(async () => (await incidentChips(chief.id)).some((chip) => /ran on a free model/.test(chip)), "the free-fallback incident");
    expect((await incidentChips(chief.id)).filter((chip) => /ran on a free model/.test(chip))).toEqual([
      expect.stringMatching(/out of funds|failed \(usage_limited\).*· free/),
    ]);
    // One report for the move, not an engine-fallback as well.
    expect((await incidentChips(chief.id)).some((chip) => /continued on another engine/.test(chip))).toBe(false);

    // Turn start: Claude now rests, so the next turn goes straight to free and is reported again.
    const next = await turn(bot.id, "Add the metrics section.");
    expect(texts(next)).toContain(FREE_REPLY);
    await waitFor(async () => (await incidentChips(chief.id)).filter((chip) => /ran on a free model/.test(chip)).length === 2, "the second free-fallback incident");
  }, 90_000);

  it("runs a client-data bot on the free engine when the setting is on", async () => {
    await includeFree(true);
    const { bot } = await team("Clients");
    expect(bot.clientData).not.toBe(false);
    writeFileSync(claudeModeFile, "usage-limit");
    const messages = await turn(bot.id, "Draft the client report.");
    expect(texts(messages)).toContain(FREE_REPLY);
    expect(freeRequests).toBeGreaterThan(0);
  }, 60_000);

  it("gives a free turn the same memory and context as a paid one", async () => {
    // Paid: the subscription turn gets PAW in its prompt and the Nexus tools.
    await includeFree(false);
    const { bot: paid } = await team("Paid", false);
    rmSync(claudeDump, { force: true });
    await turn(paid.id, "Draft the weekly update.");
    const dump = JSON.parse(readFileSync(claudeDump, "utf8"));
    expect(dump.systemPrompt).toContain("Shared context (PAW)");

    // Free: the failover turn and the next turn both reach the free provider
    // with the same PAW/ICM context and Nexus tools as every other turn.
    await includeFree(true);
    const { bot } = await team("Unlocked", false);
    writeFileSync(claudeModeFile, "usage-limit");
    const before = freeBodies.length;
    expect(texts(await turn(bot.id, "Draft the weekly update."))).toContain(FREE_REPLY);
    expect(texts(await turn(bot.id, "Add the metrics section."))).toContain(FREE_REPLY);
    const sent = freeBodies.slice(before);
    expect(sent.length).toBeGreaterThanOrEqual(2);
    for (const body of sent) {
      const tools = (body.tools ?? []).map((tool) => tool.function?.name ?? "");
      expect(tools.some((name) => /nexus/i.test(name))).toBe(true);
      expect(tools.some((name) => /memory_update/.test(name))).toBe(true);
    }
  }, 120_000);
});
