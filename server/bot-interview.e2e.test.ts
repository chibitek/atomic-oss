// The "New bot" interview through the real server (shared/bot-interview.ts,
// src/lib/bot-interview.ts). It runs the interview exactly as the dialog does,
// every question left at its default, and checks that a bot and its routines
// exist; then Chibi's card (start_bot_interview), and Nexus's calm "not
// turned on for your company yet" answer shown as-is instead of a failure.
// POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createFromInterview, type InterviewRequest } from "../src/lib/bot-interview.ts";
import { BOT_INTERVIEW_CARD_TEXT, defaultAnswers, type BotInterviewContext } from "../shared/bot-interview.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const CAPABILITY_KEY = "bot-interview-e2e-capability-key-0123456789abcd";
const NEXUS = "https://api.nexus.example.invalid/mcp";
const MOCHII = "https://mochii-mcp.example.invalid/api/mcp";
const CALM = "Your organization's Nexus memory space is being set up. Please contact Chibitek and we'll finish turning it on for you.";
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("New bot interview e2e", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";

  const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  /** The dialog's request function, over the same HTTP API. */
  const request: InterviewRequest = async <T,>(path: string, init?: { method?: string; body?: string }) => {
    const res = await fetch(`${BASE}${path}`, { method: init?.method ?? "GET", headers: { "content-type": "application/json" }, body: init?.body });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`${path}: ${res.status} ${JSON.stringify(body)}`);
    return body as T;
  };
  const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
  const getBot = async (id: string) => (await bots()).find((bot) => bot.id === id);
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
    chmodSync(FAKE_CLAUDE, 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-bot-interview-"));
    const dataDir = join(home, ".atomic-app");
    mkdirSync(dataDir, { recursive: true });
    // A stand-in for the sign-in bridge that relays what Nexus answers a
    // company without the grant: HTTP 403 with code nexus_not_enabled.
    mkdirSync(join(home, "mcp-remote"), { recursive: true });
    writeFileSync(join(home, "mcp-remote", "proxy.js"), [
      "process.stdin.on('data', (chunk) => {",
      "  for (const line of String(chunk).split('\\n').filter(Boolean)) {",
      "    const frame = JSON.parse(line);",
      "    if (frame.id === undefined) continue;",
      `    const body = JSON.stringify({ error: ${JSON.stringify(CALM)}, requestId: 'r1', code: 'nexus_not_enabled' });`,
      "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, error: { code: -32001, message: 'Error POSTing to endpoint (HTTP 403): ' + body } }) + '\\n');",
      "  }",
      "});",
    ].join("\n"));
    const bridge = (url: string) => ({ command: process.execPath, args: [join(home, "mcp-remote", "proxy.js"), url], env: { CHIBITEK_MCP_BRAND: "x" }, enabled: true });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: { fakeClaude: { driver: "claudeAgent", displayName: "Claude", config: { cli: FAKE_CLAUDE, permissionMode: "bypassPermissions" } } },
      // A client's computer: seeded with Chibitek's servers, and setup said
      // "No, I don't work at Chibitek". Both stay: they connect as the person.
      mcpServers: { mochii: bridge(MOCHII), nexus: bridge(NEXUS) },
      onboarding: { setup: { chibitek: false } },
      profile: { name: "Kevin Example", email: "kevin@example.com" },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: { ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT),
        OMB_MODEL_LEVELS_REFRESH: "0", OMB_TEST_INTERNAL_CAPABILITY_KEY: CAPABILITY_KEY },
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
  }, 60_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    rmSync(home, { recursive: true, force: true });
  });

  it("offers Chibitek's Mochii and Nexus to a client too, each needing a one-time sign-in as the person", async () => {
    const context = (await api("GET", "/api/bot-interview/context")).body as BotInterviewContext;
    expect(context.timeZone).toBeTruthy();
    expect(context.takenNames).toContain("Chibi");
    expect(context.tools).toEqual([
      { id: "mcp:mochii", kind: "mcp", name: "mochii", status: "signIn" },
      { id: "mcp:nexus", kind: "mcp", name: "nexus", status: "signIn" },
    ]);
  });

  it("shows Nexus's own calm notice when it is not turned on for the company, never an error", async () => {
    const probed = await api("POST", "/api/mcp/servers/nexus/test?connect=1");
    expect(probed.body).toEqual({ ok: false, error: CALM, notice: CALM });
    const context = (await api("GET", "/api/bot-interview/context")).body as BotInterviewContext;
    expect(context.tools.find((tool) => tool.id === "mcp:nexus")).toEqual({ id: "mcp:nexus", kind: "mcp", name: "nexus", status: "unavailable", reason: CALM });
    const servers = (await api("GET", "/api/mcp/servers")).body.servers as any[];
    expect(servers.find((server) => server.name === "nexus").unavailable).toBe(CALM);
    expect(servers.find((server) => server.name === "mochii").unavailable).toBeUndefined();
  });

  it("creates a working bot and its routines from an interview left entirely at its defaults", async () => {
    const context = (await api("GET", "/api/bot-interview/context")).body as BotInterviewContext;
    const answers = defaultAnswers(context);
    const result = await createFromInterview(request, answers, context, { mode: "team", ownerName: "Kevin Example" });
    expect(result.warnings).toEqual([]);

    const bot = await getBot(result.bot.id);
    expect(bot).toMatchObject({ name: "Max", title: "Work assistant", color: "coral" });
    expect(bot.soul).toContain("You are Max, Kevin's work assistant in Atomic.");
    expect(bot.soul).toContain("Never paste technical error messages.");
    // nothing that only works after a sign-in is mounted behind the person's back
    expect(bot.mcpServers).toEqual([]);
    expect(bot.modelSelection.instanceId).toBe("fakeClaude");

    const routines = ((await api("GET", "/api/routines")).body.routines as any[])
      .filter((routine) => routine.botId === bot.id)
      .sort((a, b) => a.name.localeCompare(b.name));
    expect(routines.map((routine) => [routine.name, routine.enabled, routine.schedule])).toEqual([
      ["Morning brief", true, { type: "daily", time: "08:00", weekdays: [1, 2, 3, 4, 5] }],
      ["Weekly review", true, { type: "daily", time: "15:00", weekdays: [5] }],
    ]);
    expect(routines.every((routine) => typeof routine.nextRunAt === "number")).toBe(true);

    // the next interview never offers a name that is taken
    const next = (await api("GET", "/api/bot-interview/context")).body as BotInterviewContext;
    expect(next.takenNames).toContain("Max");
  });

  it("lets Chibi open the interview as a card, once, and shows the bot it made", async () => {
    const chibi = (await bots()).find((bot) => bot.builtin === "chibi");
    const auth = await token(chibi.id, chibi.threadId);
    const opened = await api("POST", "/api/internal/bot-interview", { purpose: "inbox", what_for: "keep my inbox under control", focus: "Moveen clients" }, auth);
    expect(opened.status, JSON.stringify(opened.body)).toBe(201);
    const again = await api("POST", "/api/internal/bot-interview", { name: "Ivy" }, auth);
    expect(again.body).toEqual({ messageId: opened.body.messageId, reused: true });

    const card = (await getBot(chibi.id)).messages.find((message: any) => message.id === opened.body.messageId);
    expect(card).toMatchObject({
      role: "bot", kind: "text", text: BOT_INTERVIEW_CARD_TEXT,
      botInterview: { mode: "team", status: "open", prefill: { purpose: "inbox", purposeDetail: "keep my inbox under control", focus: "Moveen clients", name: "Ivy" } },
    });

    const context = (await api("GET", "/api/bot-interview/context")).body as BotInterviewContext;
    const created = await createFromInterview(request, defaultAnswers(context, card.botInterview.prefill), context, { mode: "team" });
    expect(created.bot.name).toBe("Ivy");
    const settled = await api("POST", `/api/bots/${chibi.id}/bot-interview-cards/${card.id}`, { threadId: chibi.threadId, status: "created", createdBotId: created.bot.id });
    expect(settled.status).toBe(200);
    const after = (await getBot(chibi.id)).messages.find((message: any) => message.id === card.id);
    expect(after.botInterview).toMatchObject({ status: "created", createdBotId: created.bot.id, createdBotName: "Ivy" });
  });

  it("refuses the card to a bot that is not Chibi or a Chief", async () => {
    const plain = (await bots()).find((bot) => bot.name === "Max");
    const auth = await token(plain.id, plain.threadId);
    expect((await api("POST", "/api/internal/bot-interview", {}, auth)).status).toBe(403);
  });
});
