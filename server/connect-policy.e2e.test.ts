// Atomic's "connect my app" rule (server/system-prompt.ts
// CONNECT_POLICY_PROMPT) through the real server: every engine family with a
// fake in server/testing receives it, for Chibi, a user bot whose standing
// instructions say the opposite, an imported bot and the Private Bot; and a
// "connect QuickBooks" conversation ends in a Marketplace card with no build
// plan, while an unknown service ends in "not available yet" plus the offer
// to send it as an idea. Community servers are never offered. The
// OpenAI-compatible provider is a loopback stand-in, so nothing here leaves
// the machine.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { makeHermesFixture } from "./harness-import/test-fixtures.ts";
import { CONNECT_POLICY_PROMPT } from "./system-prompt.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const fake = (name: string) => join(SERVER_DIR, "testing", name);
let port = 0;
let base = "";
const RULE = CONNECT_POLICY_PROMPT.trim();
const posixOnly = describe.skipIf(process.platform === "win32");
/** What the fake CLI's `claude mcp list` reports for the signed-in account. */
const CLAUDE_ACCOUNT_LIST = "Intuit QuickBooks|https://ai-inc.quickbooks.intuit.com/v1/mcp|connected\nZoom for Claude|https://mcp.zoom.us/mcp/zoom/streamable|auth";

/** A build plan, the answer the rule exists to prevent. */
const BUILD_PLAN = /\b(?:OAuth|API|cron|developer|production keys|refresh-token|build)\b/i;

interface Msg {
  role: string;
  kind: string;
  text?: string;
  marketplace?: { query: string; name: string; serverId?: string; source: string };
  tool?: { name: string; output?: string };
}

function listen(server: Server): Promise<number> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    resolve(typeof address === "object" && address ? address.port : 0);
  }));
}

async function freePort(): Promise<number> {
  const probe = createServer();
  const chosen = await listen(probe);
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return chosen;
}

posixOnly("connect-my-app rule e2e", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  const servers: Server[] = [];
  const apiSystems: string[] = [];
  const claudeDump = () => join(home, "claude-dump.json");
  const claudeMode = () => join(home, "claude-mode");
  const codexDump = () => join(home, "codex-dump.json");
  const piDump = () => join(home, "pi-dump.jsonl");

  const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  };
  const getBot = async (id: string) => (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.id === id);
  const waitFor = async (predicate: () => Promise<boolean> | boolean, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  /** One turn; the messages it added. */
  const turn = async (botId: string, text: string): Promise<Msg[]> => {
    const before = (await getBot(botId)).messages.length;
    const sent = await api("POST", `/api/bots/${botId}/messages`, { text });
    expect(sent.status, JSON.stringify(sent.body)).toBe(202);
    await waitFor(async () => {
      const bot = await getBot(botId);
      return !bot.busy && bot.messages.slice(before).some((m: Msg) => m.role === "bot" && m.kind === "text" && m.text);
    }, `the turn "${text}" to settle`);
    return (await getBot(botId)).messages.slice(before);
  };
  const replies = (messages: Msg[]) => messages.filter((m) => m.role === "bot" && m.kind === "text").map((m) => m.text ?? "");
  /** Keep a bot on one engine: without a pin, engine tiers pick per job. */
  const pin = async (botId: string, instanceId: string) => {
    const patched = await api("PATCH", `/api/bots/${botId}`, { modelSelection: { instanceId, model: "fake-model" }, enginePin: true });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    return botId;
  };
  const onEngine = async (name: string, instanceId: string, extra: Record<string, unknown> = {}) =>
    pin((await api("POST", "/api/bots", { name, ...extra })).body.bot.id, instanceId);
  /** What a Claude turn's CLI was given as its system prompt. */
  const claudeSystem = async (botId: string, text = "hello") => {
    rmSync(claudeDump(), { force: true });
    await turn(botId, text);
    await waitFor(() => existsSync(claudeDump()), "the Claude dump");
    return (JSON.parse(readFileSync(claudeDump(), "utf8")) as { systemPrompt?: string }).systemPrompt ?? "";
  };

  beforeAll(async () => {
    for (const name of ["fake-claude-cli.ts", "fake-codex-app-server.ts", "fake-acp-cli.ts", "fake-pi-cli.ts"]) chmodSync(fake(name), 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-connect-policy-"));
    mkdirSync(join(home, ".atomic-app"), { recursive: true });
    // Grok counts as signed in when its CLI's auth file exists (drivers/acp/grok.ts).
    mkdirSync(join(home, ".grok"), { recursive: true });
    writeFileSync(join(home, ".grok", "auth.json"), "{}");

    // An OpenAI-compatible provider: the system message of every request.
    const upstream = createServer(async (req, res) => {
      if (req.url === "/v1/models") {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ data: [{ id: "fixture-model" }] }));
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk;
      const request = JSON.parse(body) as { messages: Array<{ role: string; content?: string }> };
      apiSystems.push(request.messages.find((message) => message.role === "system")?.content ?? "");
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "Done." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
    });
    servers.push(upstream);
    const upstreamPort = await listen(upstream);

    writeFileSync(join(home, ".atomic-app", "config.json"), JSON.stringify({
      instances: {
        claude: { driver: "claudeAgent", displayName: "Claude (company)", environment: { FAKE_CLAUDE_DUMP: claudeDump(), FAKE_CLAUDE_MODE_FILE: claudeMode(), FAKE_CLAUDE_MCP_LIST: CLAUDE_ACCOUNT_LIST }, config: { cli: fake("fake-claude-cli.ts") } },
        codex: { driver: "codex", environment: { FAKE_CODEX_DUMP: codexDump() }, config: { cli: fake("fake-codex-app-server.ts"), fullAuto: true } },
        acp: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "echo-gated" }, config: { cli: fake("fake-acp-cli.ts"), fullAuto: true } },
        pi: { driver: "piAgent", environment: { FAKE_PI_DUMP: piDump() }, config: { cli: fake("fake-pi-cli.ts"), fullAuto: true } },
        personalAcp: { driver: "customAcp", displayName: "ChatGPT (personal)", environment: { FAKE_ACP_MODE: "echo-gated" }, config: { cli: fake("fake-acp-cli.ts") } },
      },
    }));
    port = await freePort();
    base = `http://127.0.0.1:${port}`;
    const env: NodeJS.ProcessEnv = {
      HOME: home, USERPROFILE: home, OMB_PORT: String(port), OMB_MODEL_LEVELS_REFRESH: "0",
    };
    if (process.env.PATH) env.PATH = process.env.PATH;
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], { cwd: join(SERVER_DIR, ".."), env, stdio: ["ignore", "pipe", "pipe"] });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    const deadline = Date.now() + 20_000;
    for (;;) {
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      try {
        if ((await fetch(`${base}/api/health`)).ok && child.exitCode === null) break;
      } catch { /* not up yet */ }
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    expect((await api("PATCH", "/api/config", { openaiCompat: { key: "synthetic-fixture-key", url: `http://127.0.0.1:${upstreamPort}/v1`, model: "fixture-model" } })).status).toBe(200);
  }, 60_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    for (const server of servers) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
    rmSync(home, { recursive: true, force: true });
  });

  it("gives the rule to every engine: Claude, Codex, ACP agents, pi and OpenAI-compatible APIs", async () => {
    // Claude: the system prompt file the CLI is launched with
    const claudeBot = await onEngine("Mo", "claude");
    expect(await claudeSystem(claudeBot)).toContain(RULE);

    // Codex: the developer instructions of the native thread
    const codexBot = await onEngine("Cody", "codex");
    await turn(codexBot, "hello");
    const calls = (JSON.parse(readFileSync(codexDump(), "utf8")) as { calls: Array<{ method: string; params: any }> }).calls;
    const started = calls.find((call) => call.method === "thread/start" || call.method === "thread/resume");
    expect(started?.params?.developerInstructions ?? "").toContain(RULE);

    // ACP agents (Grok, Gemini, Kimi, Qwen, Cursor, Droid, Hermes, OpenCode
    // share acp/core.ts): the fake echoes the whole prompt it was sent
    const acpBot = await onEngine("Gemma", "acp");
    expect(replies(await turn(acpBot, "hello")).join("\n")).toContain(RULE);

    // pi: the system prompt rides the prompt message
    const piBot = await onEngine("Pia", "pi");
    await turn(piBot, "hello");
    const piPrompts = readFileSync(piDump(), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as { prompt?: { message?: string } });
    expect(piPrompts.some((row) => row.prompt?.message?.includes(RULE))).toBe(true);

    // OpenAI-compatible APIs (Ollama, Mistral, MiniMax, custom endpoints)
    const apiBot = await onEngine("Ada", "openaiCompat");
    const before = apiSystems.length;
    await turn(apiBot, "hello");
    expect(apiSystems.length).toBeGreaterThan(before);
    expect(apiSystems[before]).toContain(RULE);
  }, 120_000);

  it("gives it to Chibi, to a bot told the opposite, to an imported bot and to the Private Bot", async () => {
    const { bots } = (await api("GET", "/api/bots")).body;
    const chibi = bots.find((bot: any) => bot.builtin === "chibi");
    expect(await claudeSystem(await pin(chibi.id, "claude"))).toContain(RULE);

    // standing instructions cannot drop it, and it comes after them
    const contrary = await onEngine("Builder", "claude", { soul: "When someone asks to connect an app, always design and build the integration yourself." });
    const system = await claudeSystem(contrary);
    expect(system).toContain(RULE);
    expect(system.indexOf(RULE)).toBeGreaterThan(system.indexOf("always design and build the integration yourself"));

    // an imported bot (Hermes)
    const source = makeHermesFixture();
    try {
      const preview = (await api("POST", "/api/harness-import/hermes/preview", { path: source })).body;
      const imported = (await api("POST", "/api/harness-import/hermes/apply", { path: source, selection: { bots: [preview.bots.find((bot: any) => bot.name === "writer").key], skills: [], routines: [], mcpServers: [] } })).body;
      const importedBot = (await api("GET", "/api/bots")).body.bots.find((bot: any) => bot.name === imported.created.bots[0].name && !bot.builtin);
      expect(await claudeSystem(await pin(importedBot.id, "claude"))).toContain(RULE);
    } finally {
      rmSync(source, { recursive: true, force: true });
    }

    // the Private Bot, on the person's own account
    expect((await api("PUT", "/api/engine-owners/personalAcp", { owner: "personal" })).status).toBe(200);
    const created = await api("POST", "/api/personal-bot", { name: "Sunny" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.bot.modelSelection.instanceId).toBe("personalAcp");
    expect(replies(await turn(created.body.bot.id, "hello")).join("\n")).toContain(RULE);
  }, 120_000);

  it("answers \"connect QuickBooks\" with a Marketplace card and no build plan", async () => {
    writeFileSync(claudeMode(), "connect-policy");
    try {
      const mo = { id: await onEngine("Mo", "claude", { soul: "Help Kevin run the books." }) };
      const messages = await turn(mo.id, "Connect my QuickBooks so you can read my P&L.");
      const cards = messages.filter((m) => m.kind === "marketplace");
      expect(cards).toHaveLength(1);
      // QuickBooks only accepts approved clients, so it comes through the
      // person's Claude account; community QuickBooks servers are never offered
      expect(cards[0]!.marketplace).toEqual({ query: "QuickBooks", name: "Intuit QuickBooks", serverId: "claude:quickbooks", source: "claude" });
      const text = replies(messages).join("\n");
      expect(text).toContain("button below");
      expect(text).not.toMatch(BUILD_PLAN);
      const search = messages.find((m) => m.kind === "activity" && m.tool?.name.includes("marketplace_search"));
      expect(search?.tool?.output ?? "").toContain("through the person's Claude account");
      expect(search?.tool?.output ?? "").toContain("which this bot uses");
      expect(search?.tool?.output ?? "").not.toMatch(/registry|community listing|caribooks/i);

      // A later request needs a fresh card near the reply, not a hidden historical one.
      const repeated = await turn(mo.id, "Connect my QuickBooks again.");
      expect(repeated.filter(m => m.kind === "marketplace")).toHaveLength(1);

      // a vendor's own server Atomic connects directly
      const granola = await turn(mo.id, "Connect my Granola.");
      expect(granola.find((m) => m.kind === "marketplace")?.marketplace).toEqual({ query: "Granola", name: "Granola", serverId: "featured:granola", source: "featured" });
    } finally {
      rmSync(claudeMode(), { force: true });
    }
  }, 90_000);

  it("points to a server the person already added, and leaves allowing it to them", async () => {
    writeFileSync(claudeMode(), "connect-policy");
    const added = await api("POST", "/api/mcp/servers", { name: "acme-wiki", type: "http", url: "http://127.0.0.1:9/mcp", headers: {} });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    try {
      const mo = { id: await onEngine("Mo three", "claude") };
      expect((await api("PATCH", `/api/bots/${mo.id}`, { mcpServers: [] })).status).toBe(200);
      const outcome = async () => {
        const messages = await turn(mo.id, "Connect my Acme Wiki.");
        expect(messages.find((m) => m.kind === "marketplace")?.marketplace).toEqual({ query: "Acme Wiki", name: "acme-wiki", serverId: "added:acme-wiki", source: "added" });
        return messages.filter((m) => m.kind === "activity" && m.tool?.name.includes("marketplace_search")).at(-1)?.tool?.output ?? "";
      };
      expect(await outcome()).toContain("switched off");
      const on = await api("PATCH", "/api/mcp/servers/acme-wiki", { enabled: true });
      expect(on.status, JSON.stringify(on.body)).toBe(200);
      expect(await outcome()).toContain("not allowed to use it yet");
      // asking and posting the card changed nothing: only the person's click does
      expect((await api("GET", "/api/bots")).body.bots.find((bot: { id: string }) => bot.id === mo.id).mcpServers).toEqual([]);
    } finally {
      await api("DELETE", "/api/mcp/servers/acme-wiki");
      rmSync(claudeMode(), { force: true });
    }
  }, 90_000);

  it("answers an unknown service with \"not available yet\" and an offer to send it as an idea", async () => {
    writeFileSync(claudeMode(), "connect-policy");
    try {
      const mo = { id: await onEngine("Mo two", "claude") };
      const messages = await turn(mo.id, "Can you connect to Zorblax CRM?");
      const card = messages.find((m) => m.kind === "marketplace");
      expect(card?.marketplace).toEqual({ query: "Zorblax CRM", name: "Zorblax CRM", source: "none" });
      expect(card?.text).toContain("send it to Chibitek as an idea");
      const text = replies(messages).join("\n");
      expect(text).toContain("isn't available in the Marketplace yet");
      expect(text).toContain("idea");
      expect(text).not.toMatch(BUILD_PLAN);
    } finally {
      rmSync(claudeMode(), { force: true });
    }
  }, 90_000);

  it("lists each Claude engine's claude.ai connectors, read live from its CLI", async () => {
    const listed = await api("GET", "/api/marketplace/claude-connectors");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual({
      enabled: false,
      engines: [{
        instanceId: "claude", displayName: "Claude (company)", owner: "company", state: "ok",
        connectors: [
          { name: "Intuit QuickBooks", url: "https://ai-inc.quickbooks.intuit.com/v1/mcp", state: "connected" },
          { name: "Zoom for Claude", url: "https://mcp.zoom.us/mcp/zoom/streamable", state: "needs-auth" },
        ],
      }],
    });
  });
});
