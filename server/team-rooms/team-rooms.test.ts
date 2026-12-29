import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CROSS_COMPANY_SHARE, SAME_COMPANY_SHARE, STAFF_CHANNEL_SHARE, STAFF_REALM } from "../../shared/team-rooms.ts";
import type { SendTurnInput } from "../contracts.ts";
import { createTeamRoomsRoutes } from "../routes/team-rooms.ts";
import { PASS } from "../routes/table.ts";
import { RoomsBackend } from "./backend.ts";
import { TeamRoomsService, type LocalBot, type RoomTurnRun } from "./service.ts";
import { FakeRoomsBackend, type FakePerson } from "./testing/fake-rooms-backend.ts";
import {
  createRoomEngineCheck, engineCanHideFiles, restrictIntegrations, ownerAllowancesApply, restrictTurnInput, roomMcpServerAllowed, roomPromptSections, roomTurnText,
  roomPeopleLine, teamRoomSystemPrompt, type RoomTurnRestriction,
} from "./turn.ts";

const KEVIN: FakePerson = { id: "11111111-1111-4111-8111-111111111111", name: "Kevin Moore", realm: "aaaaaaaa-0000-4000-8000-000000000001", realmName: "Moveen" };
const MIKE: FakePerson = { id: "22222222-2222-4222-8222-222222222222", name: "Mike Smith", realm: "bbbbbbbb-0000-4000-8000-000000000002", realmName: "Chibitek" };
const KEVIN_COLLEAGUE: FakePerson = { id: "33333333-3333-4333-8333-333333333333", name: "Kara Lee", realm: KEVIN.realm, realmName: "Moveen" };

const ERICK: FakePerson = { id: "44444444-4444-4444-8444-444444444444", name: "Erick Grau", realm: STAFF_REALM, realmName: "Chibitek" };
const AARYAN: FakePerson = { id: "55555555-5555-4555-8555-555555555555", name: "Alex Example", realm: STAFF_REALM, realmName: "Chibitek" };

const restriction = (over: Partial<RoomTurnRestriction> = {}): RoomTurnRestriction => ({
  roomId: "r1", roomTitle: "Acquisition", turnId: "t1", botDisplayName: "Acquisition Bot · Kevin",
  share: { ...CROSS_COMPANY_SHARE }, crossCompany: true, requestedByOwner: false, requestedByName: "Mike Smith", workDir: "/tmp/room-r1", ...over,
});

describe("room turn policy", () => {
  const integrations: NonNullable<SendTurnInput["integrations"]> = {
    accounts: { command: "a", args: [], env: {}, readOnlyTools: [], askTools: [] },
    agents: { command: "g", args: [], env: {} },
    browser: { command: "b", args: [], env: {} },
    phone: { command: "p", args: [], env: {} },
    hooks: { url: "http://127.0.0.1/h", token: "t" },
    custom: { nexus: { type: "http", url: "https://n", headers: {} }, mochii: { type: "http", url: "https://m", headers: {} }, github: { command: "gh", args: [], env: {} } },
  };

  it("cross-company default: no memories, accounts, files, teammates, browser or other servers", () => {
    expect(restrictIntegrations(integrations, { share: CROSS_COMPANY_SHARE })).toEqual({ hooks: integrations.hooks });
  });

  it("each share category opens only its own door", () => {
    expect(Object.keys(restrictIntegrations(integrations, { share: { ...CROSS_COMPANY_SHARE, tasks: true } }).custom ?? {})).toEqual(["mochii"]);
    expect(Object.keys(restrictIntegrations(integrations, { share: { ...CROSS_COMPANY_SHARE, memories: true } }).custom ?? {})).toEqual(["nexus"]);
    const accounts = restrictIntegrations(integrations, { share: { ...CROSS_COMPANY_SHARE, accounts: true } });
    expect(accounts.accounts).toBeTruthy();
    expect(accounts.custom).toBeUndefined();
    expect(roomMcpServerAllowed("github", { ...CROSS_COMPANY_SHARE, files: true })).toBe(false);
    expect(roomMcpServerAllowed("github", { ...CROSS_COMPANY_SHARE, files: true, accounts: true })).toBe(true);
    // Same-company default: Mochii tasks yes, Nexus no.
    expect(Object.keys(restrictIntegrations(integrations, { share: SAME_COMPANY_SHARE }).custom ?? {})).toEqual(["mochii"]);
  });

  it("holding back one category keeps the person's own CLI setup out, where a copy of it may live", () => {
    const input: SendTurnInput = { threadId: "th", text: "x", mcpFromUserConfig: true, integrations };
    for (const key of ["tasks", "memories", "accounts", "connections"] as const) {
      expect(restrictTurnInput(input, restriction({ staffChannel: true, share: { ...STAFF_CHANNEL_SHARE, [key]: false } })).mcpFromUserConfig).toBe(false);
    }
  });

  it("someone else's request reads without a card only in a staff Channel", () => {
    expect(ownerAllowancesApply(undefined)).toBe(true);
    expect(ownerAllowancesApply(restriction({ requestedByOwner: true }))).toBe(true);
    expect(ownerAllowancesApply(restriction())).toBe(false);
    expect(ownerAllowancesApply(restriction({ staffChannel: true }))).toBe(true);
  });

  it("starts fresh, without files, and never auto-approves someone else's request", () => {
    const input: SendTurnInput = {
      threadId: "th", text: "replayed local thread", approvalMode: "full", resumeCursor: "abc", transcript: [{ role: "user", text: "old" }],
      cwd: "/Users/kevin/work", additionalDirs: ["/Users/kevin/repo"], mcpFromUserConfig: true, pluginDirs: ["/p"], rtk: { command: "rtk" },
      integrations, images: [{ path: "/x.png", mime: "image/png" }] as never,
    };
    const out = restrictTurnInput(input, { ...restriction(), text: "room text" });
    expect(out).toMatchObject({
      text: "room text", approvalMode: "ask", sessionReset: true, transcript: [], cwd: "/tmp/room-r1", additionalDirs: [],
      mcpFromUserConfig: false, builtinTools: false,
    });
    expect(out.resumeCursor).toBeUndefined();
    expect(out.pluginDirs).toBeUndefined();
    expect(out.rtk).toBeUndefined();
    expect(out.images).toBeUndefined();
    expect(out.integrations).toEqual({ hooks: integrations.hooks });
    // The owner's own request keeps their approval level; files when shared.
    const owner = restrictTurnInput(input, restriction({ requestedByOwner: true, share: { ...CROSS_COMPANY_SHARE, files: true } }));
    expect(owner.approvalMode).toBe("full");
    expect(owner.cwd).toBe("/Users/kevin/work");
    expect(owner.builtinTools).toBeUndefined();
  });

  it("keeps only the room's prompt sections: no profile, PAW, memory, recent work or skills", () => {
    const sections = ["user-profile", "setup", "paw", "icm", "files", "repos", "memory", "recent", "skills", "playbooks", "addons", "coordination", "mcp", "accounts", "nexus", "mentions"]
      .map((id) => ({ id, label: id, text: `${id} text` }));
    expect(roomPromptSections(undefined, sections)).toBe(sections);
    expect(roomPromptSections(restriction(), sections).map((s) => s.id)).toEqual(["team-room", "mcp"]);
    expect(roomPromptSections(restriction({ share: { ...CROSS_COMPANY_SHARE, accounts: true } }), sections).map((s) => s.id))
      .toEqual(["team-room", "mcp", "accounts"]);
    expect(roomPromptSections(restriction({ share: { ...CROSS_COMPANY_SHARE, memories: true } }), sections).map((s) => s.id))
      .toEqual(["team-room", "mcp", "nexus"]);
  });

  it("tells the bot where it is and what it may use", () => {
    const text = teamRoomSystemPrompt(restriction());
    expect(text).toContain('Team Room "Acquisition"');
    expect(text).toContain("other companies");
    expect(text).toContain("only the room's messages and your own instructions");
    expect(text).toContain("needs your owner's approval");
    expect(teamRoomSystemPrompt(restriction({ share: { ...CROSS_COMPANY_SHARE, tasks: true }, requestedByOwner: true }))).toContain("Mochii tasks");
  });

  it("names everyone in the room so the bot can see who is there", () => {
    const people = [{ name: "Kevin Moore", company: "Moveen" }, { name: "Mike Smith", company: "Chibitek" }, { name: "Sam Rowe", company: null }];
    expect(roomPeopleLine(people)).toBe("People in this room: Kevin Moore (Moveen), Mike Smith (Chibitek), Sam Rowe.");
    expect(teamRoomSystemPrompt(restriction({ people }))).toContain("People in this room: Kevin Moore (Moveen)");
    // No roster known: the prompt is unchanged rather than claiming an empty room.
    expect(roomPeopleLine(undefined)).toBe("");
    expect(roomPeopleLine([{ name: "  ", company: null }])).toBe("");
    expect(teamRoomSystemPrompt(restriction())).not.toContain("People in this room");
    const many = Array.from({ length: 53 }, (_, index) => ({ name: `Person ${index + 1}`, company: null }));
    expect(roomPeopleLine(many)).toMatch(/Person 50, and 3 more\.$/);
  });

  it("knows which engines can hide files", () => {
    expect(engineCanHideFiles({ worksInWorkspace: false })).toBe(true);
    expect(engineCanHideFiles({ worksInWorkspace: true, builtinToolsOff: true })).toBe(true);
    expect(engineCanHideFiles({ worksInWorkspace: true, chatOnly: true })).toBe(true);
    expect(engineCanHideFiles({ worksInWorkspace: true })).toBe(false);
  });

  it("filters room engines using live sharing and capabilities without restricting ordinary chats", () => {
    let room: RoomTurnRestriction | undefined = restriction();
    let capabilities: { builtinToolsOff?: boolean } = {};
    const allowed = createRoomEngineCheck(() => room, () => capabilities);
    const engine = { instanceId: "atomic-engine", driverKind: "atomicEngine" };
    expect(allowed(engine, "room")).toBe(false);
    expect(allowed({ instanceId: "api", driverKind: "openai-compat" }, "room")).toBe(true);
    capabilities = { builtinToolsOff: true };
    expect(allowed(engine, "room")).toBe(true);
    capabilities = {};
    room = restriction({ share: { ...CROSS_COMPANY_SHARE, files: true } });
    expect(allowed(engine, "room")).toBe(true);
    room = undefined;
    expect(allowed(engine, "ordinary")).toBe(true);
  });

  it("puts the room's conversation and the ask in the turn text", () => {
    const text = roomTurnText([{ author: "Kevin", body: "Acme is the target", kind: "human" }, { author: "", body: "Mike joined.", kind: "system" }], { from: "Mike", body: "debt load?" });
    expect(text).toContain("[Kevin] Acme is the target");
    expect(text).toContain("(Mike joined.)");
    expect(text.endsWith("Mike asked you:\ndebt load?")).toBe(true);
  });
});

describe("TeamRoomsService", () => {
  let dataDir: string;
  let fake: FakeRoomsBackend;
  let runs: RoomTurnRun[];
  let bots: LocalBot[];
  let notes: string[];

  const service = (who = "stiki-kevin", installId = "kevin-mac", reply = "About $2M.") => new TeamRoomsService({
    dataDir,
    backend: new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => who, fetch: fake.fetch }),
    installId,
    device: "mac",
    localBots: () => bots,
    channelProof: async () => ({ stiki_token: "test-owner-token", installation_proof: { nonce: randomUUID() } }),
    runTurn: async (run) => {
      runs.push(run);
      return { ok: true, reply, usage: { input: 10, output: 5 } };
    },
    notify: (n) => notes.push(n.body),
    changed: () => {},
    realtime: false,
  });

  beforeEach(() => {
    dataDir = mkdtempSync(join(tmpdir(), "team-rooms-"));
    fake = new FakeRoomsBackend({ "stiki-kevin": KEVIN, "stiki-mike": MIKE, "stiki-kara": KEVIN_COLLEAGUE });
    runs = [];
    notes = [];
    bots = [
      { id: "acq", name: "Acquisition Bot", private: false, hipaa: false },
      { id: "me", name: "Sunny", private: true, hipaa: false },
    ];
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dataDir, { recursive: true, force: true });
  });

  it("is signed out, and does nothing, without a Stiki sign-in", async () => {
    const svc = new TeamRoomsService({
      dataDir, backend: new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => null, fetch: fake.fetch }),
      installId: "x", device: "mac", localBots: () => bots, runTurn: async () => ({ ok: true, reply: "" }), notify: () => {}, changed: () => {}, realtime: false,
    });
    expect(await svc.start()).toEqual({ state: "signed_out" });
    expect(svc.list()).toEqual([]);
    await expect(svc.createRoom({ title: "x" })).rejects.toMatchObject({ code: "not_signed_in" });
    svc.stop();
  });

  it("distinguishes channels and refuses a renamed specialist before contacting the backend", async () => {
    const svc = service();
    await svc.start();
    bots[0]!.name = "Chibi";
    const { roomId } = await svc.createRoom({ title: "Planning", kind: "channel" });
    expect(svc.detail(roomId)?.kind).toBe("channel");
    await expect(svc.addBot(roomId, "acq")).rejects.toThrow("Only your primary Chibi");
    expect(fake.calls.filter(c => c.route === "bots/add")).toEqual([]);
    await expect(svc.createRoom({ title: "Planning", kind: "channel", share: { localBotId: "acq", threadId: "t", history: [] } })).rejects.toThrow("without private conversation history");
    const legacy = await svc.createRoom({ title: "Legacy" });
    expect(svc.detail(legacy.roomId)?.kind).toBe("room");
    svc.stop();
  });

  it.each(["channel", "room"] as const)("routes a joined %s using its stored type", async (kind) => {
    const roomId = fake.addRoom(MIKE);
    if (kind === "channel") fake.tables.rooms!.find(room => room.id === roomId)!.source = { kind };
    const fetch = fake.fetch;
    fake.fetch = async (input, init) => {
      if (String(input).endsWith("/join")) {
        fake.addMember(roomId, KEVIN);
        return new Response(JSON.stringify({ room: { id: roomId } }), { status: 200 });
      }
      return fetch(input, init);
    };
    const svc = service();
    await svc.start();
    try {
      expect(svc.list()).toHaveLength(0);
      expect(await svc.join("a".repeat(43))).toEqual({ roomId, kind });
      expect(svc.detail(roomId)?.kind).toBe(kind);
    } finally {
      svc.stop();
    }
  });

  it("adds the primary Chibi and sends a fresh proof on claim, status and reply", async () => {
    bots[0]!.primary = true;
    const svc = service();
    await svc.start();
    try {
      const { roomId } = await svc.createRoom({ title: "Planning", kind: "channel" });
      await svc.addBot(roomId, "acq");
      const bot = svc.detail(roomId)!.bots[0]!;
      await svc.post(roomId, `@${bot.displayName} Review the plan`);
      expect(fake.tables.room_messages!.find(message => message.author_kind === "human")?.mentions).toEqual([bot.id]);
      await svc.sync();
      await vi.waitFor(() => expect(fake.calls.some(call => call.route === "turns/finish")).toBe(true));
      const writes = fake.calls.filter(call => ["bots/add", "turns/claim", "turns/status", "turns/finish"].includes(call.route));
      expect(writes.map(call => call.route)).toEqual(["bots/add", "turns/claim", "turns/status", "turns/finish"]);
      expect(writes.every(call => call.body.stiki_token === "test-owner-token")).toBe(true);
      expect(new Set(writes.map(call => (call.body.installation_proof as { nonce: string }).nonce)).size).toBe(4);
      expect(fake.tables.room_messages!.some(message => message.author_kind === "bot" && message.body === "About $2M.")).toBe(true);
    } finally { svc.stop(); }
  });

  it("a Channel that is not staff only shares nothing, whatever is stored", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.tables.rooms!.find(room => room.id === roomId)!.source = { kind: "channel" };
    bots[0]!.primary = true;
    const botId = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Chibi");
    fake.tables.room_bots!.find(bot => bot.id === botId)!.share_policy = {
      tasks: true, freeBusy: true, memories: true, accounts: true, files: true, paw: true, connections: true,
    };
    fake.post(roomId, KEVIN, "Review the plan", [botId]);
    const svc = service();
    await svc.start();
    try {
      expect(svc.detail(roomId)!.bots[0]!.share).toEqual(CROSS_COMPANY_SHARE);
      await expect(svc.setShare(botId, { share: { tasks: true } })).rejects.toThrow("everyone is Chibitek staff");
      await vi.waitFor(() => expect(runs).toHaveLength(1));
      expect(runs[0]!.restriction.share).toEqual(CROSS_COMPANY_SHARE);
    } finally {
      svc.stop();
    }
  });

  describe("staff Channels", () => {
    const channel = (...others: FakePerson[]) => {
      const roomId = fake.addRoom(ERICK);
      fake.tables.rooms!.find((row) => row.id === roomId)!.source = { kind: "channel" };
      for (const person of others) fake.addMember(roomId, person);
      return roomId;
    };
    const chibi = (roomId: string, owner: FakePerson, install: string) => fake.addBot(roomId, owner, install, "acq", "Chibi", {});

    beforeEach(() => {
      fake = new FakeRoomsBackend({ "stiki-erick": ERICK, "stiki-aaryan": AARYAN, "stiki-kevin": KEVIN });
      bots[0] = { ...bots[0]!, name: "Chibi", primary: true };
    });

    it("shares nothing when the backend does not confirm the Channel is staff only", async () => {
      const roomId = channel(AARYAN);
      const erickBot = chibi(roomId, ERICK, "erick-mac");
      fake.post(roomId, AARYAN, "@Chibi · Erick hi", [erickBot]);
      const fetch = fake.fetch;
      fake.fetch = async (input, init) => {
        const response = await fetch(input, init);
        if (!String(input).endsWith("turns/claim")) return response;
        const { staff_channel: _old, ...claim } = await response.json() as Record<string, unknown>;
        return new Response(JSON.stringify(claim), { status: 200 });
      };
      const svc = service("stiki-erick", "erick-mac");
      await svc.start();
      try {
        await vi.waitFor(() => expect(runs).toHaveLength(1));
        expect(runs[0]!.restriction).toMatchObject({ share: CROSS_COMPANY_SHARE, staffChannel: false });
      } finally { svc.stop(); }
    });

    it("once an outsider is in, a Chibi is given nothing said before they joined", async () => {
      const roomId = channel(AARYAN);
      const erickBot = chibi(roomId, ERICK, "erick-mac");
      const before = fake.post(roomId, AARYAN, "Payroll is late");
      before.created_at = new Date(Date.now() - 60_000).toISOString();
      fake.addMember(roomId, KEVIN);
      fake.post(roomId, KEVIN, "Hello from Moveen");
      fake.post(roomId, KEVIN, "@Chibi · Erick what did I miss?", [erickBot]);
      const svc = service("stiki-erick", "erick-mac");
      await svc.start();
      try {
        await vi.waitFor(() => expect(runs).toHaveLength(1));
        expect(runs[0]!.text).toContain("Hello from Moveen");
        expect(runs[0]!.text).not.toContain("Payroll");
        expect(runs[0]!.restriction.share).toEqual(CROSS_COMPANY_SHARE);
        expect(svc.detail(roomId)).toMatchObject({ staffChannel: false });
      } finally { svc.stop(); }
    });
  });

  it("refuses to share a Private Bot's thread or add it, before asking the backend", async () => {
    const svc = service();
    await svc.start();
    await expect(svc.createRoom({ title: "Mine", share: { localBotId: "me", threadId: "t", history: [] } })).rejects.toMatchObject({ code: "private_bot" });
    const roomId = (await svc.createRoom({ title: "Acquisition" })).roomId;
    await expect(svc.addBot(roomId, "me")).rejects.toMatchObject({ code: "private_bot" });
    expect(fake.calls.filter((c) => c.route === "bots/add")).toEqual([]);
    svc.stop();
  });

  it("answers a mention of its own hosted bot, with the room's words only, and never another owner's", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    const mikeBot = fake.addBot(roomId, MIKE, "mike-mac", "chibi", "Chibi");
    fake.post(roomId, KEVIN, "Acme is the target.");
    fake.post(roomId, MIKE, "hello all");
    fake.post(roomId, MIKE, "@Acquisition Bot · Kevin what is their debt load?", [kevinBot]);
    fake.post(roomId, KEVIN, "@Chibi · Mike your view?", [mikeBot]);
    expect(fake.tables.room_turns).toHaveLength(2);

    const svc = service();
    await svc.start();
    await vi.waitFor(() => expect(fake.tables.room_turns!.find((t) => t.bot_id === kevinBot)?.status).toBe("done"));
    expect(runs).toHaveLength(1);
    expect(runs[0]!.localBotId).toBe("acq");
    expect(runs[0]!.restriction).toMatchObject({ crossCompany: true, requestedByOwner: false, requestedByName: "Mike Smith", share: CROSS_COMPANY_SHARE });
    expect(runs[0]!.text).toContain("[Kevin Moore] Acme is the target.");
    expect(runs[0]!.text).toContain("Mike Smith asked you:\n@Acquisition Bot · Kevin what is their debt load?");
    // Mike's bot runs on Mike's install, never here.
    expect(fake.tables.room_turns!.find((t) => t.bot_id === mikeBot)?.status).toBe("queued");
    const reply = fake.tables.room_messages!.find((m) => m.author_kind === "bot")!;
    expect(reply).toMatchObject({ body: "About $2M.", author_bot_id: kevinBot, mentions: [] });
    const finish = fake.calls.find((c) => c.route === "turns/finish")!;
    expect(finish.body.usage).toMatchObject({ input: 10, output: 5, requested_by: MIKE.id });
    svc.stop();
  });

  it("a bot's reply that mentions another bot starts no turn", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    fake.addBot(roomId, MIKE, "mike-mac", "chibi", "Chibi");
    fake.post(roomId, MIKE, "@Acquisition Bot · Kevin ask Chibi", [kevinBot]);
    const svc = service("stiki-kevin", "kevin-mac", "@Chibi · Mike over to you");
    await svc.start();
    await vi.waitFor(() => expect(fake.tables.room_turns!.find((t) => t.bot_id === kevinBot)?.status).toBe("done"));
    expect(fake.tables.room_turns).toHaveLength(1);
    svc.stop();
  });

  it("does not run a bot that became the Private Bot, and says so in the room", async () => {
    const roomId = fake.addRoom(KEVIN);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    fake.post(roomId, KEVIN, "@Acquisition Bot · Kevin hi", [kevinBot]);
    bots[0] = { ...bots[0]!, private: true };
    const svc = service();
    await svc.start();
    await vi.waitFor(() => expect(fake.tables.room_turns![0]!.status).toBe("failed"));
    expect(runs).toEqual([]);
    svc.stop();
  });

  it("same-company room: the owner's defaults are tasks and free/busy", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, KEVIN_COLLEAGUE);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    fake.post(roomId, KEVIN_COLLEAGUE, "@Acquisition Bot · Kevin status?", [kevinBot]);
    const svc = service();
    await svc.start();
    await vi.waitFor(() => expect(runs).toHaveLength(1));
    expect(runs[0]!.restriction).toMatchObject({ crossCompany: false, share: SAME_COMPANY_SHARE });
    svc.stop();
  });

  it("posts with mentions parsed from the text, and lists the room with its banner data", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    const svc = service("stiki-mike", "mike-mac");
    await svc.start();
    await svc.post(roomId, "no mention here");
    await svc.post(roomId, "@Acquisition Bot · Kevin numbers please");
    expect(fake.tables.room_turns!.map((t) => t.bot_id)).toEqual([kevinBot]);
    const summary = svc.list()[0]!;
    expect(summary).toMatchObject({ crossCompany: true, companies: ["Moveen", "Chibitek"], isOwner: false });
    const detail = svc.detail(roomId)!;
    expect(detail.bots[0]).toMatchObject({ displayName: "Acquisition Bot · Kevin", isMine: false, available: false, localBotId: null });
    svc.stop();
  });

  it("@everyone starts every bot once, and @people starts none", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    const both = [fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot"), fake.addBot(roomId, MIKE, "mike-mac", "chibi", "Chibi")];
    const svc = service("stiki-kevin", "other-mac");
    await svc.start();
    try {
      await svc.post(roomId, "@people lunch?");
      expect(fake.tables.room_turns!).toHaveLength(0);
      await svc.post(roomId, "@everyone status please");
      expect(fake.tables.room_turns!.map((t) => t.bot_id).sort()).toEqual([...both].sort());
      expect(svc.detail(roomId)!.groupTags).toEqual(["everyone", "bots", "people"]);
    } finally { svc.stop(); }
  });

  it("an untagged answer goes to the Chibi that just spoke, and tagging a person keeps it out", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, KEVIN_COLLEAGUE);
    fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    const svc = service("stiki-kevin", "kevin-mac", "What do you need?");
    await svc.start();
    const asked = async (body: string, turns: number) => {
      await svc.post(roomId, body);
      await svc.sync();
      await vi.waitFor(() => expect(fake.tables.room_messages!.filter((m) => m.author_kind === "bot")).toHaveLength(turns));
      await svc.sync();
    };
    try {
      await asked("@Acquisition Bot · Kevin", 1);
      await asked("Check Mochii. What is my day like?", 2);
      expect(runs[1]!.text).toContain("Check Mochii. What is my day like?");
      expect(runs[1]!.restriction.requestedByOwner).toBe(true);
      await asked(`@${KEVIN_COLLEAGUE.name} did you see this?`, 2);
      await asked("It looks good to me", 2);
      expect(runs).toHaveLength(2);
    } finally { svc.stop(); }
  });

  it("mirrors the owner's approval card into the room and its decision", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    const kevinBot = fake.addBot(roomId, KEVIN, "kevin-mac", "acq", "Acquisition Bot");
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const svc = new TeamRoomsService({
      dataDir, backend: new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-kevin", fetch: fake.fetch }),
      installId: "kevin-mac", device: "mac", localBots: () => bots, notify: () => {}, changed: () => {}, realtime: false,
      runTurn: async (run) => {
        svc.bindTurnThread("thread-1", run.restriction);
        await svc.approvalOpened("thread-1", "req-1", "Send an email to Acme", "a".repeat(64));
        await gate;
        await svc.approvalResolved("thread-1", "req-1", true);
        svc.unbindTurnThread("thread-1");
        return { ok: true, reply: "Sent." };
      },
    });
    fake.post(roomId, MIKE, "@Acquisition Bot · Kevin email them", [kevinBot]);
    await svc.start();
    await vi.waitFor(() => expect(fake.tables.room_approvals).toHaveLength(1));
    expect(fake.tables.room_approvals![0]).toMatchObject({ status: "pending", approver_user_id: KEVIN.id, requested_by: MIKE.id, summary: "Send an email to Acme" });
    release();
    await vi.waitFor(() => expect(fake.tables.room_approvals![0]!.status).toBe("approved"));
    svc.stop();
  });

  it("keeps room content out of Nexus unless the person saves it, and deletes the local copy on leave", async () => {
    const roomId = fake.addRoom(KEVIN);
    fake.addMember(roomId, MIKE);
    fake.post(roomId, KEVIN, "Acme is the target.");
    const saved: string[] = [];
    const svc = new TeamRoomsService({
      dataDir, backend: new RoomsBackend({ url: "http://rooms.test", key: "k", stikiToken: async () => "stiki-mike", fetch: fake.fetch }),
      installId: "mike-mac", device: "mac", localBots: () => [], runTurn: async () => ({ ok: true, reply: "" }), notify: () => {}, changed: () => {}, realtime: false,
      saveToNexus: async ({ text }) => { saved.push(text); },
    });
    await svc.start();
    expect(saved).toEqual([]);
    const message = svc.detail(roomId)!.messages[0]!;
    await svc.saveToNexus(roomId, message.id);
    expect(saved).toEqual(["Kevin Moore: Acme is the target."]);
    expect(fake.calls.some((c) => c.route === "audit/saved-to-nexus")).toBe(true);
    const cacheDir = join(dataDir, "team-rooms", "cache", MIKE.id);
    expect(readdirSync(cacheDir)).toEqual([`${roomId}.json`]);
    await svc.leave(roomId);
    expect(existsSync(join(cacheDir, `${roomId}.json`))).toBe(false);
    expect(svc.list()).toEqual([]);
    svc.stop();
  });
});

describe("Team Rooms routes", () => {
  const ctx = (method: string, path: string, body?: unknown) => {
    const sent: { status?: number; body?: unknown } = {};
    return {
      sent,
      ctx: {
        req: {} as never, res: {} as never, url: new URL(`http://x${path}`), path, method, auth: {} as never,
        json: (_res: unknown, status: number, data: unknown) => { sent.status = status; sent.body = data; },
        readBody: async () => body,
      },
    };
  };

  it("passes channel creation through and rejects unknown types or private-history imports", async () => {
    const createRoom = vi.fn(async () => ({ roomId: "new-channel" }));
    const svc = { currentStatus: () => ({ state: "ready" }), createRoom } as unknown as TeamRoomsService;
    const routes = createTeamRoomsRoutes({ enabled: () => true, service: () => svc, reconnect: async () => ({ state: "signed_out" }), threadHistory: () => null });
    const request = ctx("POST", "/api/team-rooms", { title: "Planning", kind: "channel" });
    await routes(request.ctx as never);
    expect(request.sent.status).toBe(200);
    expect(createRoom).toHaveBeenCalledWith({ title: "Planning", kind: "channel" });
    for (const body of [{ title: "x", kind: "other" }, { title: "x", kind: "channel", share: {} }]) {
      const invalid = ctx("POST", "/api/team-rooms", body);
      await routes(invalid.ctx as never);
      expect(invalid.sent.status).toBe(400);
    }
    expect(createRoom).toHaveBeenCalledTimes(1);
  });

  it("are off by default: the list says so and every other route is 404", async () => {
    const routes = createTeamRoomsRoutes({ enabled: () => false, service: () => null, reconnect: async () => ({ state: "signed_out" }), threadHistory: () => null });
    const list = ctx("GET", "/api/team-rooms");
    await routes(list.ctx as never);
    expect(list.sent).toEqual({ status: 200, body: { enabled: false } });
    const join = ctx("POST", "/api/team-rooms/join", { link: "x" });
    await routes(join.ctx as never);
    expect(join.sent.status).toBe(404);
    const other = ctx("GET", "/api/bots");
    expect(await routes(other.ctx as never)).toBe(PASS);
  });

  it("with the flag on and nobody signed in, ask for the Chibitek sign-in", async () => {
    const routes = createTeamRoomsRoutes({ enabled: () => true, service: () => null, reconnect: async () => ({ state: "signed_out" }), threadHistory: () => null });
    const list = ctx("GET", "/api/team-rooms");
    await routes(list.ctx as never);
    expect(list.sent.body).toMatchObject({ enabled: true, status: { state: "signed_out" }, rooms: [] });
    const join = ctx("POST", "/api/team-rooms/join", { link: "x" });
    await routes(join.ctx as never);
    expect(join.sent).toMatchObject({ status: 401, body: { code: "not_signed_in" } });
  });
});
