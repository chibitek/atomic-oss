// Team Rooms through the real server and the fake Claude CLI
// (docs/chibitek/team-room-plan.md). The rooms backend is the in-memory fake
// (server/team-rooms/testing/fake-rooms-backend.ts) on a loopback port; the
// signed-in person is the loopback-only test seam (server/team-rooms/host.ts).
// Kevin's install hosts Acquisition Bot; Mike, from another company, asks it.
// Proves on the engine's real argv, system prompt and MCP config that a
// cross-company room turn gets no memories, accounts, files or other
// servers; that someone else's request asks the bot's owner and the room
// sees the owner's decision; that usage is tagged; and
// that the Private Bot cannot be added. POSIX-gated like the other CLI e2es.
import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startFakeNexus, type FakeNexus } from "./testing/fake-nexus-mcp-server.ts";
import { FakeRoomsBackend, type FakePerson } from "./team-rooms/testing/fake-rooms-backend.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const FAKE_CLAUDE = join(SERVER_DIR, "testing", "fake-claude-cli.ts");
const PORT = 18800 + Math.floor(Math.random() * 10_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

const KEVIN: FakePerson = { id: "11111111-1111-4111-8111-111111111111", name: "Kevin Moore", realm: "aaaaaaaa-0000-4000-8000-000000000001", realmName: "Moveen" };
const MIKE: FakePerson = { id: "22222222-2222-4222-8222-222222222222", name: "Mike Smith", realm: "bbbbbbbb-0000-4000-8000-000000000002", realmName: "Chibitek" };

posixOnly("Team Rooms e2e", () => {
  let child: ChildProcess;
  let rooms: Server;
  let fake: FakeRoomsBackend;
  let nexus: FakeNexus;
  let home: string;
  let dataDir: string;
  let dumpFile: string;
  let stderr = "";
  let botId = "";
  let roomId = "";
  let roomBotId = "";

  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${BASE}${path}`, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const waitFor = async <T,>(read: () => Promise<T | null | undefined> | T | null | undefined, what: string, ms = 30_000): Promise<T> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
  };
  const dump = () => JSON.parse(readFileSync(dumpFile, "utf8")) as { argv: string[]; systemPrompt?: string; mcpConfig?: { mcpServers?: Record<string, unknown> }; cwd: string };
  const ledger = () => {
    const dir = join(dataDir, "usage");
    if (!existsSync(dir)) return [] as any[];
    return readdirSync(dir).flatMap((file) => readFileSync(join(dir, file), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line)));
  };
  const messages = async (threadId: string) => ((await api("GET", `/api/threads/${threadId}/messages`)).body?.messages ?? []) as any[];

  beforeAll(async () => {
    chmodSync(FAKE_CLAUDE, 0o755);
    fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN, "stiki-mike": MIKE });
    nexus = await startFakeNexus();
    rooms = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", async () => {
        const response = await fake.fetch(`http://127.0.0.1${req.url}`, { method: req.method, headers: req.headers as Record<string, string>, ...(body ? { body } : {}) });
        res.writeHead(response.status, { "content-type": "application/json" });
        res.end(await response.text());
      });
    });
    await new Promise<void>((resolve) => rooms.listen(0, "127.0.0.1", resolve));
    const roomsPort = (rooms.address() as { port: number }).port;

    home = mkdtempSync(join(tmpdir(), "omb-team-rooms-"));
    dataDir = join(home, ".atomic-app");
    dumpFile = join(home, "claude-dump.json");
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "config.json"), JSON.stringify({
      instances: { fakeClaude: { driver: "claudeAgent", displayName: "Claude (company)", config: { cli: FAKE_CLAUDE } } },
      // The seeded Chibitek servers: an ordinary turn mounts them.
      mcpServers: { nexus: { type: "http", url: nexus.url, headers: {} }, mochii: { type: "http", url: "https://mochii.invalid/mcp" } },
      features: { teamRooms: true },
    }));
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], {
      cwd: join(SERVER_DIR, ".."),
      env: {
        ...(process.env.PATH ? { PATH: process.env.PATH } : {}), HOME: home, USERPROFILE: home, OMB_PORT: String(PORT), OMB_MODEL_LEVELS_REFRESH: "0",
        ATOMIC_ROOMS_URL: `http://127.0.0.1:${roomsPort}`, ATOMIC_ROOMS_KEY: "test",
        OMB_TEST_STIKI_SESSION: JSON.stringify({ token: "stiki-kevin", userId: KEVIN.id, name: KEVIN.name, orgId: KEVIN.realm, orgName: KEVIN.realmName }),
        OMB_TEST_ROOMS_POLL_MS: "300",
        FAKE_CLAUDE_DUMP: dumpFile, FAKE_CLAUDE_ASK: "1",
        // Every turn makes one write-looking tool call, which asks first.
        FAKE_CLAUDE_TOOL_CALLS: JSON.stringify([{ name: "Bash", input: { command: "echo sending the email" } }]),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    await waitFor(async () => {
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      try { return (await fetch(`${BASE}/api/health`)).ok; } catch { return false; }
    }, "the server", 20_000);
    await waitFor(async () => ((await api("GET", "/api/instances")).body.instances as any[]).find((i) => i.instanceId === "fakeClaude")?.models?.default, "the engine");
    const created = await api("POST", "/api/bots", { name: "Acquisition Bot" });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    botId = created.body.bot.id;
    const patched = await api("PATCH", `/api/bots/${botId}`, { modelSelection: { instanceId: "fakeClaude", model: "fake-model" } });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
  }, 60_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      if (!child || child.exitCode !== null) return resolve();
      child.on("close", () => resolve());
      setTimeout(() => (child.kill("SIGKILL"), resolve()), 5_000).unref?.();
    });
    await new Promise<void>((resolve) => (rooms ? rooms.close(() => resolve()) : resolve()));
    await nexus?.close();
    if (home) rmSync(home, { recursive: true, force: true });
  });

  it("is signed in as Kevin through the seam and lists no rooms yet", async () => {
    const list = await waitFor(async () => {
      const body = (await api("GET", "/api/team-rooms")).body;
      return body?.status?.state === "ready" ? body : null;
    }, "the rooms service");
    expect(list).toMatchObject({ enabled: true, status: { state: "ready", userId: KEVIN.id, company: "Moveen" }, rooms: [] });
  });

  it("an ordinary turn of the bot mounts the seeded servers (the contrast)", async () => {
    const bot = (await api("GET", "/api/bots")).body.bots.find((b: any) => b.id === botId);
    expect((await api("POST", `/api/bots/${botId}/messages`, { text: "hello", threadId: bot.threadId })).status).toBe(202);
    const card = await waitFor(async () => (await messages(bot.threadId)).find((m) => m.kind === "options" && m.card?.requestId && !m.card.answered), "the ordinary card");
    expect((await api("POST", `/api/threads/${bot.threadId}/respond`, { requestId: card.card.requestId, behavior: "allow" })).status).toBe(200);
    await waitFor(async () => !(await api("GET", "/api/bots")).body.bots.find((b: any) => b.id === botId).busy && existsSync(dumpFile), "the ordinary turn");
    const ordinary = dump();
    expect(Object.keys(ordinary.mcpConfig?.mcpServers ?? {})).toEqual(expect.arrayContaining(["nexus", "mochii"]));
    expect(ordinary.argv.join(" ")).not.toContain("--tools ");
    // The ordinary turn is written to the owner's Nexus (the contrast).
    await waitFor(() => nexus.memories.some((memory) => memory.content.includes("hello from fake claude") || memory.title.includes("hello")), "the ordinary Nexus write");
    rmSync(dumpFile, { force: true });
  });

  it("answers Mike in a cross-company room with nothing shared, asks Kevin, and tags the usage", async () => {
    const installId = readFileSync(join(dataDir, "team-rooms", "install-id"), "utf8").trim();
    roomId = fake.addRoom(KEVIN, "Acquisition");
    fake.addMember(roomId, MIKE);
    roomBotId = fake.addBot(roomId, KEVIN, installId, botId, "Acquisition Bot");
    const mikeBot = fake.addBot(roomId, MIKE, "mike-mac", "chibi", "Chibi");
    fake.post(roomId, KEVIN, "Acme is the target. Their CFO is Dana.");
    fake.post(roomId, MIKE, "hello everyone");
    fake.post(roomId, MIKE, "@Acquisition Bot · Kevin what is their debt load?", [roomBotId]);

    // The room turn opens Kevin's approval card, never auto-approved.
    const approval = await waitFor(() => fake.tables.room_approvals![0], "the room approval");
    expect(approval).toMatchObject({ status: "pending", approver_user_id: KEVIN.id, requested_by: MIKE.id });
    const threads = JSON.parse(readFileSync(join(dataDir, "team-rooms", "threads.json"), "utf8")) as Record<string, string>;
    const threadId = threads[`${roomId}:${botId}`]!;
    const card = await waitFor(async () => (await messages(threadId)).find((m) => m.kind === "options" && m.card?.requestId && !m.card.answered), "Kevin's card");

    // What the engine was given.
    const seen = dump();
    const tools = seen.argv.indexOf("--tools");
    expect(tools).toBeGreaterThan(-1);
    expect(seen.argv[tools + 1]).toBe("");
    expect(Object.keys(seen.mcpConfig?.mcpServers ?? {})).not.toEqual(expect.arrayContaining(["nexus"]));
    expect(Object.keys(seen.mcpConfig?.mcpServers ?? {})).not.toContain("mochii");
    expect(seen.systemPrompt).toContain('Team Room "Acquisition"');
    expect(seen.systemPrompt).toContain("only the room's messages and your own instructions");
    expect(seen.systemPrompt).not.toMatch(/MEMORY\.md|Recent work|About the user/);
    expect(realpathSync(seen.cwd)).toBe(realpathSync(join(dataDir, "team-rooms", "work", roomId)));
    expect(seen.argv.join(" ")).not.toContain("--resume");

    // Kevin allows it (and "always" does not stick for someone else's ask).
    const answered = await api("POST", `/api/threads/${threadId}/respond`, { requestId: card.card.requestId, behavior: "allow", always: true });
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    await waitFor(() => fake.tables.room_approvals![0]!.status === "approved", "the room to see the decision");
    const turn = await waitFor(() => fake.tables.room_turns!.find((t) => t.bot_id === roomBotId && t.status === "done"), "the turn to finish");
    const reply = fake.tables.room_messages!.find((m) => m.turn_id === turn.id)!;
    expect(reply).toMatchObject({ author_kind: "bot", author_bot_id: roomBotId, mentions: [] });
    expect(String(reply.body).length).toBeGreaterThan(0);
    // Mike's bot runs on Mike's computer, never on Kevin's.
    expect(fake.tables.room_turns!.find((t) => t.bot_id === mikeBot)).toBeUndefined();
    await waitFor(() => ledger().find((row) => row.threadId === threadId), "the usage row");
    expect(ledger().find((row) => row.threadId === threadId)).toMatchObject({ botId, room: { roomId, requestedBy: "Mike Smith" } });

    // Room content never reaches anyone's Nexus: no write-back, and no
    // read-back into a cross-company turn.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(JSON.stringify(nexus.memories)).not.toMatch(/debt load|Acme is the target/);
    expect(seen.systemPrompt).not.toContain("What Nexus remembers");

    // The room appears for Kevin with the cross-company banner data.
    const detail = (await api("GET", `/api/team-rooms/${roomId}`)).body;
    expect(detail).toMatchObject({ crossCompany: true, companies: ["Moveen", "Chibitek"], isOwner: true });
    expect(detail.bots.find((b: any) => b.id === roomBotId)).toMatchObject({ isMine: true, localBotId: botId });
  }, 90_000);

  it("never lets the Private Bot into a room", async () => {
    const personal = await api("POST", "/api/personal-bot", { name: "Sunny" });
    expect(personal.status, JSON.stringify(personal.body)).toBe(201);
    const added = await api("POST", `/api/team-rooms/${roomId}/bots`, { botId: personal.body.bot.id });
    expect(added).toMatchObject({ status: 403, body: { code: "private_bot" } });
    const shared = await api("POST", "/api/team-rooms", { title: "Mine", share: { botId: personal.body.bot.id, threadId: personal.body.bot.threadId } });
    expect(shared).toMatchObject({ status: 403, body: { code: "private_bot" } });
    expect(fake.calls.filter((call) => call.route === "bots/add" || call.route === "rooms/create")).toEqual([]);
  });

  it("posts Kevin's own message with mentions parsed from the text", async () => {
    const before = fake.tables.room_turns!.length;
    expect((await api("POST", `/api/team-rooms/${roomId}/messages`, { body: "Thanks, noted." })).status).toBe(200);
    expect(fake.tables.room_turns!.length).toBe(before);
    expect(fake.tables.room_messages!.at(-1)).toMatchObject({ author_user_id: KEVIN.id, body: "Thanks, noted.", mentions: [] });
  });
});
