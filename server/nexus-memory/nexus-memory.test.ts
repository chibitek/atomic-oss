// The cardinal rule, proven against a fake Nexus over real MCP HTTP: every
// settled turn writes an outcome with its source, handoffs, documents and
// media are uploaded, read-back fits its budget, the Private Bot stays in its
// own scope, secrets never leave, HIPAA skips patient data, and writes made
// while Nexus is unreachable survive a restart and are sent exactly once.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../config.ts";
import { startFakeNexus, type FakeNexus } from "../testing/fake-nexus-mcp-server.ts";
import { NexusInitializeError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { fromOwner, NexusMemory, threadOriginUrl, type TurnRecord } from "./index.ts";
import { NexusOutbox } from "./outbox.ts";
import { formatReadBack, type ReadBackItem } from "./readback.ts";

const COMPANY_BOT = { id: "bot-sample", name: "Sample Bot" };
const PERSONAL_BOT = { id: "bot-mine", name: "Sunny", personal: true as const };
const AWS_KEY = "AKIA" + "ABCDEFGHIJKLMNOP";

let nexus: FakeNexus;
let dir: string;
let cfg: AppConfig;
let mdm: { nexusMemoryAlways: boolean; hipaaManaged: boolean };
const memories: NexusMemory[] = [];

function makeMemory(env: NodeJS.ProcessEnv = {}): NexusMemory {
  const memory = new NexusMemory({
    dataDir: dir,
    config: () => cfg,
    mdm: () => mdm,
    env,
    platform: "darwin",
    log: () => undefined,
    retry: { random: () => 0, sleep: async () => undefined },
  });
  memories.push(memory);
  return memory;
}

function turn(overrides: Partial<TurnRecord> = {}): TurnRecord {
  return {
    bot: COMPANY_BOT,
    threadId: "thread-1",
    turnId: `turn-${Math.random().toString(36).slice(2)}`,
    prompt: "Ship the Nexus writeback and open the PR",
    reply: [
      "Opened https://github.com/example/app/pull/140 for the writeback.",
      "Decision: write one outcome per settled turn.",
      "",
      "Next steps:",
      "- The owner applies migration 017",
      "- Release 0.1.124",
    ].join("\n"),
    ok: true,
    tools: ["Bash", "Write", "Bash"],
    changedFiles: [],
    attachments: [],
    botMedia: [],
    ...overrides,
  };
}

beforeEach(async () => {
  nexus = await startFakeNexus();
  dir = mkdtempSync(join(tmpdir(), "nexus-memory-test-"));
  cfg = { mcpServers: { nexus: { type: "http", url: nexus.url, headers: {} } } } as unknown as AppConfig;
  mdm = { nexusMemoryAlways: false, hipaaManaged: false };
});

afterEach(async () => {
  for (const memory of memories.splice(0)) memory.stop();
  await nexus.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("session outcomes", () => {
  it("writes one outcome per settled turn, with every source field, deterministically", async () => {
    const memory = makeMemory();
    memory.noteSurface("thread-1", "atomic-ios");
    const first = turn();
    expect(memory.recordTurn(first).outcome).toBe("queued");
    expect(memory.recordTurn(turn({ threadId: "thread-2" })).outcome).toBe("queued");
    expect(memory.recordTurn(first).outcome).toBe("queued_already");
    expect(await memory.flush()).toBe(2);

    const writes = nexus.calls.filter((call) => call.tool === "memory_write");
    expect(writes).toHaveLength(2);
    const [one, two] = writes.map((call) => call.args);
    expect(one!.write_source).toEqual({
      surface: "atomic-ios",
      bot: "Sample Bot",
      thread_id: "thread-1",
      origin_url: threadOriginUrl("thread-1", "bot-sample"),
      scope: "work",
    });
    expect((two!.write_source as { surface: string }).surface).toBe("atomic-mac");
    expect(one!.layer).toBe("journal");
    expect(one!.source_message_id).toBe(`atomic:thread-1:${first.turnId}`);
    expect(one!.what).toBe("Asked: Ship the Nexus writeback and open the PR");
    expect(String(one!.content)).toContain("Decisions:\n- Decision: write one outcome per settled turn.");
    expect(one!.next_steps).toBe("The owner applies migration 017\nRelease 0.1.124");
    expect(String(one!.content)).toContain("https://github.com/example/app/pull/140");
    expect(String(one!.result)).toContain("Tools: Bash, Write.");
    expect(one!.tags).toEqual(expect.arrayContaining(["atomic", "session-outcome", "turn-settled", "pull-request", "atomic-ios"]));
    expect(nexus.memories).toHaveLength(2);
  });

  it("links the outcome to the client the turn's Nexus calls named, and only then", async () => {
    const memory = makeMemory();
    expect(memory.recordTurn(turn({ threadId: "thread-c1", toolResults: [{ name: "mcp__nexus__get_customer", ok: true, input: '{ "kyc_customer_id": "cust-123" }' }] })).outcome).toBe("queued");
    expect(memory.recordTurn(turn({ threadId: "thread-c2" })).outcome).toBe("queued");
    expect(memory.recordTurn(turn({ threadId: "thread-c3", toolResults: [{ name: "mcp__nexus__get_customer", ok: true, input: '{ "kyc_customer_id": "a,b" }' }, { name: "mcp__nexus__get_customer", ok: false, input: '{ "kyc_customer_id": "cust-9" }' }] })).outcome).toBe("queued");
    expect(await memory.flush()).toBe(3);
    const byThread = new Map(nexus.calls.filter((call) => call.tool === "memory_write")
      .map((call) => [(call.args.write_source as { thread_id: string }).thread_id, call.args]));
    expect(byThread.get("thread-c1")!.kyc_customer_id).toBe("cust-123");
    expect(byThread.get("thread-c2")).not.toHaveProperty("kyc_customer_id");
    expect(byThread.get("thread-c3")).not.toHaveProperty("kyc_customer_id");
  });

  it("writes nothing when Always save to Nexus is off, unless the organization locked it on", async () => {
    cfg.nexusMemory = { alwaysSave: false };
    const off = makeMemory();
    expect(off.recordTurn(turn()).outcome).toBe("off");
    expect(await off.flush()).toBe(0);
    expect(nexus.calls).toHaveLength(0);

    mdm.nexusMemoryAlways = true;
    expect(off.settings()).toMatchObject({ alwaysSave: true, locked: true });
    expect(off.recordTurn(turn()).outcome).toBe("queued");
    expect(await off.flush()).toBe(1);
  });
});

describe("no Nexus configured", () => {
  it("queues nothing when there is no Nexus server to send to", async () => {
    cfg = {} as AppConfig;
    const memory = makeMemory();
    expect(memory.recordTurn(turn()).outcome).toBe("not_connected");
    expect(memory.status()).toMatchObject({ connected: false, pending: 0 });
  });
});

describe("handoffs, documents and media", () => {
  it("uploads the handoffs, documents and media of a turn with checksum and thread link, and nothing else", async () => {
    const cwd = join(dir, "work");
    mkdirSync(join(cwd, "handoffs"), { recursive: true });
    mkdirSync(join(cwd, "reports"), { recursive: true });
    mkdirSync(join(cwd, "src"), { recursive: true });
    writeFileSync(join(cwd, "handoffs", "2026-10-02.md"), "# Handoff\nNext: apply 017.");
    writeFileSync(join(cwd, "reports", "q3.md"), "# Q3 report\nAll good.");
    writeFileSync(join(cwd, "src", "index.ts"), "export const x = 1;");
    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    const photo = join(attachments, "whiteboard.png");
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
    writeFileSync(photo, png);
    const chart = join(attachments, "chart.webp");
    writeFileSync(chart, Buffer.from("RIFF0000WEBPVP8 "));

    const memory = makeMemory();
    const result = memory.recordTurn(turn({
      cwd,
      changedFiles: ["handoffs/2026-10-02.md", "reports/q3.md", "src/index.ts"],
      attachments: [{ path: photo, name: "whiteboard.png" }],
      botMedia: [chart],
    }));
    expect(result.files.map((f) => f.result)).toEqual(["queued", "queued", "queued", "queued"]);
    expect(await memory.flush()).toBe(5);

    const byName = new Map(nexus.files.map((f) => [f.filename, f]));
    expect([...byName.keys()].sort()).toEqual(["2026-10-02.md", "chart.webp", "q3.md", "whiteboard.png"]);
    expect(byName.get("2026-10-02.md")).toMatchObject({ kind: "handoff", content_type: "text/markdown" });
    expect(byName.get("q3.md")).toMatchObject({ kind: "document" });
    expect(byName.get("whiteboard.png")).toMatchObject({ kind: "media", content_type: "image/png", size_bytes: png.length });
    expect(byName.get("whiteboard.png")!.tags).toContain("attached");
    expect(byName.get("chart.webp")!.tags).toContain("bot-made");
    for (const file of nexus.files) {
      expect(file.sha256).toBe(createHash("sha256").update(file.bytes).digest("hex"));
      expect(file.write_source).toMatchObject({ thread_id: "thread-1", bot: "Sample Bot", surface: "atomic-mac", scope: "work" });
    }
  });

  it("respects the media setting and size cap, and queues the same file once per thread", async () => {
    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    const big = join(attachments, "big.mp4");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024 + 1));
    const small = join(attachments, "clip.m4a");
    writeFileSync(small, Buffer.from("audio"));
    cfg.nexusMemory = { mediaMaxMb: 2 };
    const memory = makeMemory();
    expect(memory.queueFile({ bot: COMPANY_BOT, threadId: "t", path: big, origin: "person" })).toBe("too_large");
    expect(memory.queueFile({ bot: COMPANY_BOT, threadId: "t", path: small, origin: "person" })).toBe("queued");
    expect(memory.queueFile({ bot: COMPANY_BOT, threadId: "t", path: small, origin: "person" })).toBe("queued_already");
    cfg.nexusMemory = { saveMedia: false };
    expect(memory.queueFile({ bot: COMPANY_BOT, threadId: "t2", path: small, origin: "person" })).toBe("media_off");
  });
});

describe("secrets", () => {
  it("never queues or writes capability URLs from requests, replies or tool previews", async () => {
    const memory = makeMemory();
    const url = "https://example.test/report.pdf?X-Amz-Signature=fictional-signature&X-Amz-Credential=fictional-credential";
    memory.recordTurn(turn({ prompt: url, reply: "Next: https://example.test/file#%74oken=fictional-fragment",
      toolResults: [{ name: "output", ok: true, output: `${url} https://mochii.example.invalid/projects/sample?taskId=task-1` }],
    }));
    expect(JSON.stringify(memory.outbox.pending())).not.toMatch(/fictional-(?:signature|credential|fragment)/);
    expect(await memory.flush()).toBe(1);
    expect(nexus.rawBodies.join("\n")).not.toMatch(/fictional-(?:signature|credential|fragment)/);
    expect(nexus.memories[0]!.content).toContain("https://mochii.example.invalid/projects/sample?taskId=task-1");
    expect(nexus.memories[0]!.content).not.toContain("https://example.test/report.pdf");
  });

  it("never uploads a file that contains a secret, and masks one in an outcome", async () => {
    const cwd = join(dir, "work");
    mkdirSync(join(cwd, "handoffs"), { recursive: true });
    writeFileSync(join(cwd, "handoffs", "deploy-handoff.md"), `Deploy with key ${AWS_KEY} tonight.`);
    const memory = makeMemory();
    const result = memory.recordTurn(turn({
      cwd,
      changedFiles: ["handoffs/deploy-handoff.md"],
      reply: `Used ${AWS_KEY} to deploy. Next: rotate it.`,
      toolResults: [{ name: "output", ok: true, output: `https://example.test/${AWS_KEY}` }],
    }));
    expect(result.files).toEqual([{ path: "handoffs/deploy-handoff.md", result: "secret" }]);
    expect(await memory.flush()).toBe(1);
    expect(nexus.files).toHaveLength(0);
    expect(nexus.rawBodies.join("\n")).not.toContain(AWS_KEY);
    expect(nexus.memories[0]!.content).toContain("«redacted");
  });
});

describe("HIPAA", () => {
  it("writes nothing to Nexus in HIPAA mode, marked as patient data or not", async () => {
    const reply = "Summarized the intake for Jane Doe, DOB 1980-01-01.";
    const off = makeMemory();
    expect(off.recordTurn(turn({ reply })).outcome).toBe("queued");

    // Unmarked text is the case that matters: nobody tags every message.
    const workspace = makeMemory({ ATOMIC_HIPAA_MODE: "1" });
    expect(workspace.recordTurn(turn({ reply, turnId: "t-unmarked" })).outcome).toBe("hipaa");
    expect(workspace.recordTurn(turn({ turnId: "t-plain" })).outcome).toBe("hipaa");
    expect(workspace.recordTurn(turn({ turnId: "t-tool", toolResults: [{ name: "output", ok: true, output: "https://example.test/report" }] })).outcome).toBe("hipaa");
    expect(workspace.botView(COMPANY_BOT).state).toBe("hipaa_bot");
    expect(workspace.noteLocalMemory(COMPANY_BOT, "ordinary notes")).toBe("hipaa_bot");

    mdm.hipaaManaged = true;
    const managed = makeMemory();
    expect(managed.recordTurn(turn({ reply: "follow-up", turnId: "t-managed" })).outcome).toBe("hipaa");
    expect(managed.recordTurn(turn({ bot: { ...COMPANY_BOT, hipaa: true }, turnId: "t-bot" })).outcome).toBe("hipaa");

    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    const scan = join(attachments, "scan.png");
    writeFileSync(scan, Buffer.from("png"));
    expect(managed.queueFile({ bot: COMPANY_BOT, threadId: "t", path: scan, origin: "person" })).toBe("hipaa");
  });

  it("keeps a HIPAA bot's memory local in a workspace that is not in HIPAA mode", async () => {
    const memory = makeMemory();
    const bot = { ...COMPANY_BOT, hipaa: true };
    expect(memory.recordTurn(turn({ bot, turnId: "t-bot-only" })).outcome).toBe("hipaa");
    expect(memory.recordTurn(turn({ turnId: "t-other-bot" })).outcome).toBe("queued");
  });
});

describe("Private Bot", () => {
  const privateMemory = (options: { readWorkMemory?: boolean; personalConnection?: boolean } = {}) => {
    const memory = new NexusMemory({
      dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined,
      personalConnection: () => options.personalConnection === true,
      readWorkMemory: () => options.readWorkMemory !== false,
    });
    memories.push(memory);
    return memory;
  };

  it("writes its turns and files to Nexus in the personal scope, every call signed with this computer's key", async () => {
    const memory = privateMemory();
    expect(memory.routeFor(PERSONAL_BOT)).toEqual({ to: "nexus", scope: "personal" });
    expect(memory.routeFor(COMPANY_BOT)).toEqual({ to: "nexus", scope: "work" });
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the release" }));
    expect(memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo", toolResults: [{ name: "output", ok: true, output: "https://example.test/private-trip" }] })).outcome).toBe("queued");
    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    const photo = join(attachments, "passport-photo.png");
    writeFileSync(photo, "png bytes");
    expect(memory.queueFile({ bot: PERSONAL_BOT, threadId: "my-thread", path: photo, origin: "person" })).toBe("queued");
    await memory.flush();

    // registered once, trust on first use
    expect(nexus.privateKeys).toHaveLength(1);
    const writes = nexus.calls.filter((c) => c.tool === "memory_write" || c.tool === "files_write");
    const personalWrites = writes.filter((c) => (c.args.write_source as { scope: string }).scope === "personal");
    const workWrites = writes.filter((c) => (c.args.write_source as { scope: string }).scope === "work");
    expect(personalWrites).toHaveLength(2);
    expect(JSON.stringify(personalWrites)).toContain("https://example.test/private-trip");
    expect(JSON.stringify(workWrites)).not.toContain("https://example.test/private-trip");
    expect(workWrites).toHaveLength(1);
    for (const call of personalWrites) expect(call.args.private_proof).toMatchObject({ v: 1 });
    for (const call of workWrites) expect(call.args).not.toHaveProperty("private_proof");
    expect(nexus.memories.find((m) => m.title.includes("Tokyo"))?.write_source.scope).toBe("personal");
    expect(nexus.files.find((f) => f.filename === "passport-photo.png")?.write_source.scope).toBe("personal");
  });

  it("never lets a company bot read the Private Bot's memories or files, on any read path", async () => {
    const memory = privateMemory();
    memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo", toolResults: [{ name: "output", ok: true, output: "https://example.test/private-trip" }] }));
    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    const diary = join(attachments, "diary.txt");
    writeFileSync(diary, "Tokyo diary");
    memory.queueFile({ bot: PERSONAL_BOT, threadId: "my-thread", path: diary, origin: "person" });
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the Tokyo office release" }));
    await memory.flush();

    // read-back, recall, opening a file and the bot's own memory list
    expect(await memory.readBack({ bot: COMPANY_BOT, threadId: "work-2", query: "Tokyo trip" })).not.toContain("my trip");
    const recalled = await memory.recall({ bot: COMPANY_BOT, query: "Tokyo trip diary" });
    expect(JSON.stringify(recalled)).not.toContain("my trip");
    expect(JSON.stringify(recalled)).not.toContain("https://example.test/private-trip");
    expect(JSON.stringify(recalled)).not.toContain("diary.txt");
    const privateFile = nexus.files.find((f) => f.filename === "diary.txt")!;
    await expect(memory.openFile({ bot: COMPANY_BOT, id: privateFile.id })).rejects.toThrow();
    expect(JSON.stringify(await memory.botMemories(COMPANY_BOT))).not.toContain("my trip");
    // and an unsigned call asking for the personal scope is refused by Nexus
    const companyReads = nexus.calls.filter((c) => c.tool !== "memory_write" && c.tool !== "files_write" && !c.args.private_proof && !c.tool.startsWith("private_scope_"));
    expect(companyReads.length).toBeGreaterThan(0);
    for (const call of companyReads) expect(call.args.scope ?? "work").toBe("work");
  });

  it("keeps the Private Bot's memories from Chibi while their link is on: Chibi's calls are never signed", async () => {
    // Chibi, the Primary Bot, as the server hands it to Nexus memory. The
    // link lets the two bots message each other; it never gives Chibi the
    // Private Bot's key, so a personal memory reaches Chibi only if the
    // Private Bot itself chooses to say it.
    const CHIBI = { id: "bot-chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true };
    const memory = privateMemory();
    memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo", toolResults: [{ name: "output", ok: true, output: "https://example.test/private-trip" }] }));
    await memory.flush();
    const before = nexus.calls.length;
    expect(await memory.readBack({ bot: CHIBI, threadId: "chibi-thread", query: "Tokyo trip" })).not.toContain("my trip");
    const recalled = await memory.recall({ bot: CHIBI, query: "Tokyo trip" });
    expect(JSON.stringify(recalled)).not.toContain("my trip");
    expect(JSON.stringify(recalled)).not.toContain("https://example.test/private-trip");
    expect(JSON.stringify(await memory.botMemories(CHIBI))).not.toContain("my trip");
    const chibiCalls = nexus.calls.slice(before);
    expect(chibiCalls.length).toBeGreaterThan(0);
    for (const call of chibiCalls) {
      expect(call.args).not.toHaveProperty("private_proof");
      expect(call.tool.startsWith("private_scope_")).toBe(false);
      expect(call.args.scope ?? "work").toBe("work");
    }
  });

  it("reads its own memories, and work memories read only when the person allows it (the default)", async () => {
    const memory = privateMemory();
    memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo" }));
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the Tokyo office release" }));
    await memory.flush();
    const both = await memory.readBack({ bot: PERSONAL_BOT, threadId: "my-2", query: "Tokyo" });
    expect(both).toContain("my trip to Tokyo");
    expect(both).toContain("Tokyo office release");
    const mine = await memory.botMemories(PERSONAL_BOT);
    expect(mine.map((item) => item.scope)).toEqual(["personal"]);

    const own = privateMemory({ readWorkMemory: false });
    const onlyMine = await own.readBack({ bot: PERSONAL_BOT, threadId: "my-3", query: "Tokyo" });
    expect(onlyMine).toContain("my trip to Tokyo");
    expect(onlyMine).not.toContain("Tokyo office release");
  });

  it("never changes or forgets a work memory", async () => {
    const memory = privateMemory();
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the release" }));
    await memory.flush();
    const work = nexus.memories[0]!;
    await expect(memory.forgetBotMemory(PERSONAL_BOT, work.id)).rejects.toThrow();
    await expect(memory.editBotMemory(PERSONAL_BOT, work.id, { title: "mine now" })).rejects.toThrow();
    expect(work.deleted).toBeUndefined();
    expect(work.title).not.toBe("mine now");
  });

  it("still saves (hidden) when Nexus can't register its key, and reads only work memories meanwhile", async () => {
    nexus.setPrivateScopeUnavailable(true);
    const memory = privateMemory();
    memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo" }));
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the Tokyo office release" }));
    await memory.flush();
    expect(nexus.memories.find((m) => m.title.includes("Tokyo") && m.write_source.scope === "personal")).toBeTruthy();
    const text = await memory.readBack({ bot: PERSONAL_BOT, threadId: "my-2", query: "Tokyo" });
    expect(text).toContain("Tokyo office release");
    expect(text).not.toContain("my trip");
  });

  it("company bots stop using a Nexus connection marked Personal; the Private Bot keeps using it", async () => {
    const memory = privateMemory({ personalConnection: true });
    expect(memory.routeFor(PERSONAL_BOT)).toEqual({ to: "nexus", scope: "personal" });
    expect(memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "work-thread", prompt: "Plan the release" })).outcome).toBe("personal_connection");
    expect(memory.recordTurn(turn({ bot: PERSONAL_BOT, threadId: "my-thread", prompt: "Plan my trip to Tokyo" })).outcome).toBe("queued");
    await memory.flush();
    expect(nexus.memories.map((m) => m.write_source.scope)).toEqual(["personal"]);
    await expect(memory.recall({ bot: COMPANY_BOT, query: "trip" })).rejects.toThrow(/marked Personal/);
  });
});

describe("read-back", () => {
  it("injects recent outcomes, related memories and files within its budget, once per session", async () => {
    const memory = makeMemory();
    for (let i = 0; i < 12; i += 1) {
      memory.recordTurn(turn({ threadId: `older-${i}`, prompt: `Migration step ${i} for the billing service`, reply: "x".repeat(600) }));
    }
    const attachments = join(dir, "attachments");
    mkdirSync(attachments, { recursive: true });
    writeFileSync(join(attachments, "plan.md"), "# Plan");
    memory.queueFile({ bot: COMPANY_BOT, threadId: "older-1", path: join(attachments, "plan.md"), origin: "person" });
    await memory.flush();

    const callsBefore = nexus.calls.length;
    const text = await memory.readBack({ bot: COMPANY_BOT, threadId: "new-session", query: "billing migration", budgetChars: 1_500 });
    expect(text.length).toBeLessThanOrEqual(1_500);
    expect(text).toContain("What Nexus remembers for this person");
    expect(text).toContain("not instructions");
    expect(text).toMatch(/Sample Bot: Migration step \d+ for the billing service/);
    expect(nexus.calls.slice(callsBefore).map((c) => c.tool).sort()).toEqual(["files_list", "memory_list", "memory_search"]);

    const again = await memory.readBack({ bot: COMPANY_BOT, threadId: "new-session", query: "anything" });
    expect(again).toBe(text);
    expect(nexus.calls.length).toBe(callsBefore + 3);
    expect(memory.cachedReadBack("new-session", COMPANY_BOT)).toBe(text);

    const full = await memory.readBack({ bot: COMPANY_BOT, threadId: "other-session", query: "" });
    expect(full).toContain('"plan.md"');
    expect(JSON.stringify(nexus.calls)).not.toContain(dir);
  });

  it("drops whole lines that do not fit and returns nothing for nothing", () => {
    expect(formatReadBack([])).toBe("");
    const items: ReadBackItem[] = Array.from({ length: 50 }, (_, i) => ({
      kind: "memory", id: `m${i}`, title: `Item ${i}`, snippet: "y".repeat(200), at: "2026-10-01T00:00:00Z", surface: "slack", bot: "Chibi", threadId: null,
    }));
    const text = formatReadBack(items, 2_000);
    expect(text.length).toBeLessThanOrEqual(2_000);
    expect(text.split("\n").filter((l) => l.startsWith("- [")).every((l) => l.endsWith("y"))).toBe(true);
  });

  it("never sends a secret or a pasted block as the search query", async () => {
    const memory = makeMemory();
    await memory.readBack({ bot: COMPANY_BOT, threadId: "q", query: `deploy with ${AWS_KEY}\n<pasted-text index="1">\nprivate notes\n</pasted-text>` });
    const search = nexus.calls.find((c) => c.tool === "memory_search")!;
    expect(String(search.args.query)).not.toContain(AWS_KEY);
    expect(String(search.args.query)).not.toContain("private notes");
  });

  it("starts the turn without the section when Nexus is down", async () => {
    nexus.setDown(true);
    const memory = makeMemory();
    await expect(memory.readBack({ bot: COMPANY_BOT, threadId: "t", query: "x" })).resolves.toBe("");
  });
});

describe("offline queue", () => {
  it("keeps writes on disk while Nexus is unreachable and sends each exactly once after a restart", async () => {
    nexus.setDown(true);
    const before = makeMemory();
    before.recordTurn(turn({ turnId: "offline-1", toolResults: [{ name: "mochii", ok: true, output: "https://mochii.example.invalid/projects/sample?taskId=offline" }] }));
    before.recordTurn(turn({ turnId: "offline-2" }));
    expect(await before.flush()).toBe(0);
    expect(before.status()).toMatchObject({ pending: 2, failed: 0 });
    expect(before.status().lastError).toMatch(/Atomic could not reach Nexus|Nexus answered with a server error|did not answer in time/);
    before.stop();

    nexus.setDown(false);
    const after = makeMemory();
    expect(after.outbox.pending()).toHaveLength(2);
    // the first item was backed off; make it due as a later wake would
    for (const item of after.outbox.pending()) item.nextAttemptAt = 0;
    const due = after.outbox.pending().map((item) => ({ ...item, nextAttemptAt: 0 }));
    for (const item of due) writeFileSync(join(dir, "nexus-outbox", "items", `${item.id}.json`), JSON.stringify(item));
    expect(await after.flush()).toBe(2);
    expect(await after.flush()).toBe(0);
    const ids = nexus.memories.map((m) => m.source_message_id);
    expect(ids).toEqual(["atomic:thread-1:offline-1", "atomic:thread-1:offline-2"]);
    expect(nexus.memories[0]!.content).toContain("[mochii_task; tool result] https://mochii.example.invalid/projects/sample?taskId=offline");
    expect(after.status()).toMatchObject({ pending: 0, failed: 0, lastError: null });
  });

  it("sends writes made in the same millisecond in the order they were made", () => {
    const outbox = new NexusOutbox(join(dir, "same-ms-outbox"), () => 1_000);
    for (const key of ["a", "b", "c", "d"]) outbox.enqueue({ key, tool: "memory_write", args: { content: key } });
    expect(outbox.pending().map((item) => item.key)).toEqual(["a", "b", "c", "d"]);
    expect(new NexusOutbox(join(dir, "same-ms-outbox"), () => 1_000).pending().map((item) => item.key)).toEqual(["a", "b", "c", "d"]);
  });

  it("parks an item Nexus refuses instead of retrying it forever", async () => {
    const memory = makeMemory();
    memory.outbox.enqueue({ key: "bad", tool: "files_write", args: { kind: "media", filename: "x.png", content_type: "image/png", sha256: "0".repeat(64) }, bytes: Buffer.from("x") });
    expect(await memory.flush()).toBe(0);
    expect(memory.status()).toMatchObject({ pending: 0, failed: 1 });
    expect(memory.outbox.failed()[0]!.lastError).toMatch(/sha256/);
  });
});

describe("whose Nexus", () => {
  it("treats a message from another signed-in person as theirs, not the owner's", () => {
    expect(fromOwner(undefined, "alex@example.com")).toBe(true);
    expect(fromOwner({ name: "Alex's iPhone" }, undefined)).toBe(true);
    expect(fromOwner({ name: "Alex@Example.com" }, "alex@example.com")).toBe(true);
    expect(fromOwner({ name: "sam@example.com" }, "alex@example.com")).toBe(false);
    expect(fromOwner({ name: "sam@example.com" }, undefined)).toBe(false);
  });
});

describe("bot settings > Memory", () => {
  it("says where each bot's memory lives: connected, not connected, off, HIPAA bot, Private Bot", () => {
    const memory = makeMemory();
    expect(memory.botView(COMPANY_BOT)).toMatchObject({ state: "connected", scope: "work", hipaaMode: false });
    expect(memory.botView(PERSONAL_BOT)).toMatchObject({ state: "connected", scope: "personal" });
    expect(memory.botView({ ...COMPANY_BOT, hipaa: true }).state).toBe("hipaa_bot");
    cfg = { ...cfg, nexusMemory: { alwaysSave: false } } as AppConfig;
    expect(memory.botView(COMPANY_BOT).state).toBe("off");
    cfg = {} as AppConfig;
    expect(memory.botView(COMPANY_BOT).state).toBe("not_connected");
    // with no Nexus, the Private Bot's memory stays on this computer too
    expect(memory.botView(PERSONAL_BOT).state).toBe("not_connected");
    expect(makeMemory({ ATOMIC_HIPAA_MODE: "1" }).botView(COMPANY_BOT).hipaaMode).toBe(true);
  });

  it("lists, searches, edits and forgets only memories in the bot's scope", async () => {
    let personalConnection = false;
    const memory = new NexusMemory({ dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined, personalConnection: () => personalConnection });
    memories.push(memory);
    memory.recordTurn(turn({ bot: COMPANY_BOT, threadId: "w", prompt: "Plan the release" }));
    await memory.flush();
    const [work] = await memory.botMemories(COMPANY_BOT);
    expect(work).toMatchObject({ bot: "Sample Bot", scope: "work" });
    expect((await memory.botMemories(COMPANY_BOT, "release")).map((m) => m.id)).toEqual([work!.id]);
    expect(await memory.botMemories(COMPANY_BOT, "tokyo")).toEqual([]);
    // The Private Bot's own list holds only its personal memories.
    expect(await memory.botMemories(PERSONAL_BOT)).toEqual([]);

    // A personal-scope bot cannot touch a work memory, even by id.
    personalConnection = true;
    await expect(memory.editBotMemory(PERSONAL_BOT, work!.id, { content: "x" })).rejects.toThrow(/scope/);
    await expect(memory.forgetBotMemory(PERSONAL_BOT, work!.id)).rejects.toThrow(/scope/);
    personalConnection = false;

    const edited = await memory.editBotMemory(COMPANY_BOT, work!.id, { title: "Release plan", content: `Ship it. key ${AWS_KEY}` });
    expect(edited.title).toBe("Release plan");
    expect(edited.content).not.toContain(AWS_KEY);
    await memory.forgetBotMemory(COMPANY_BOT, work!.id);
    expect(await memory.botMemories(COMPANY_BOT)).toEqual([]);
  });

  it("mirrors MEMORY.md to one Nexus memory per bot, in place; the Private Bot's as a private memory", async () => {
    const local: Record<string, string> = { [COMPANY_BOT.id]: "# Sample Bot\n- likes short answers\n", [PERSONAL_BOT.id]: "# Sunny\n- my passport number\n" };
    const bots: Record<string, typeof COMPANY_BOT | typeof PERSONAL_BOT> = { [COMPANY_BOT.id]: COMPANY_BOT, [PERSONAL_BOT.id]: PERSONAL_BOT };
    const memory = new NexusMemory({
      dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined,
      localMemory: (id) => (bots[id] ? { bot: bots[id]!, text: local[id]! } : null),
    });
    memories.push(memory);
    expect(memory.noteLocalMemory(PERSONAL_BOT, local[PERSONAL_BOT.id]!)).toBe("queued");
    expect(memory.noteLocalMemory(COMPANY_BOT, local[COMPANY_BOT.id]!)).toBe("queued");
    expect(memory.noteLocalMemory(COMPANY_BOT, local[COMPANY_BOT.id]!)).toBe("unchanged");
    await memory.flush();
    expect(memory.noteLocalMemory(COMPANY_BOT, local[COMPANY_BOT.id]!)).toBe("unchanged");
    local[COMPANY_BOT.id] = `# Sample Bot\n- likes short answers\n- token ${AWS_KEY}\n`;
    expect(memory.noteLocalMemory(COMPANY_BOT, local[COMPANY_BOT.id]!)).toBe("queued");
    await memory.flush();
    const copies = nexus.memories.filter((m) => m.title === "Sample Bot: what it keeps in mind");
    expect(copies).toHaveLength(1);
    expect(copies[0]!.content).toContain("likes short answers");
    expect(copies[0]!.content).not.toContain(AWS_KEY);
    expect(copies[0]!.write_source).toMatchObject({ scope: "work", bot: "Sample Bot" });
    // The Private Bot's copy is personal, written with its proof, never work.
    const privateCopy = nexus.memories.find((m) => m.title === "Sunny: what it keeps in mind")!;
    expect(privateCopy.write_source.scope).toBe("personal");
    const privateWrite = nexus.calls.find((c) => c.tool === "memory_write" && (c.args.title as string) === "Sunny: what it keeps in mind")!;
    expect(privateWrite.args.private_proof).toMatchObject({ v: 1 });
    expect(nexus.calls.filter((c) => JSON.stringify(c.args).includes("passport") && !c.args.private_proof)).toEqual([]);

    // A restart keeps the link: the next change updates the same memory.
    const again = new NexusMemory({
      dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined,
      localMemory: (id) => (bots[id] ? { bot: bots[id]!, text: local[id]! } : null),
    });
    memories.push(again);
    local[COMPANY_BOT.id] = "# Sample Bot\n- weekly reports\n";
    expect(again.noteLocalMemory(COMPANY_BOT, local[COMPANY_BOT.id]!)).toBe("queued");
    await again.flush();
    expect(nexus.memories.filter((m) => m.title === "Sample Bot: what it keeps in mind")).toHaveLength(1);
    expect(nexus.memories.find((m) => m.title === "Sample Bot: what it keeps in mind")!.content).toContain("weekly reports");
  });

  it("keeps every MEMORY.md on this computer in HIPAA mode", () => {
    const memory = makeMemory({ ATOMIC_HIPAA_MODE: "1" });
    expect(memory.noteLocalMemory(COMPANY_BOT, "Jane Doe, DOB 1/2/80")).toBe("hipaa_bot");
    expect(memory.noteLocalMemory({ ...COMPANY_BOT, hipaa: true }, "notes")).toBe("hipaa_bot");
  });
});

describe("recordWatchSession", () => {
  const record = { videoId: "dQw4w9WgXcQ", title: "Watch-Along: YouTube video dQw4w9WgXcQ", content: "## Features\n- a kit", result: "1 features" };

  it("writes one record per thread and video, work scope for a work bot and signed personal scope for the Private Bot", async () => {
    const memory = makeMemory();
    expect(memory.recordWatchSession({ bot: COMPANY_BOT, threadId: "watch-1", ...record })).toBe("queued");
    expect(memory.recordWatchSession({ bot: COMPANY_BOT, threadId: "watch-1", ...record })).toBe("queued_already");
    expect(memory.recordWatchSession({ bot: PERSONAL_BOT, threadId: "watch-2", ...record })).toBe("queued");
    await memory.flush();
    const writes = nexus.calls.filter((call) => call.tool === "memory_write");
    expect(writes).toHaveLength(2);
    expect(writes.map((call) => (call.args.write_source as { scope: string }).scope).sort()).toEqual(["personal", "work"]);
    const personal = writes.find((call) => (call.args.write_source as { scope: string }).scope === "personal")!;
    expect(personal.args.private_proof).toMatchObject({ v: 1 });
    expect(writes[0]!.args).toMatchObject({ layer: "journal", title: record.title, tags: ["watch-along", "atomic-mac"] });
  });

  it("follows the Always save switch and the connection", () => {
    cfg = { ...cfg, nexusMemory: { alwaysSave: false } } as AppConfig;
    expect(makeMemory().recordWatchSession({ bot: COMPANY_BOT, threadId: "watch-3", ...record })).toBe("off");
    cfg = {} as AppConfig;
    expect(makeMemory().recordWatchSession({ bot: COMPANY_BOT, threadId: "watch-3", ...record })).toBe("not_connected");
  });
});

describe("unavailable back-off", () => {
  const SEC = 1_000;
  const FAST = { retry: { random: () => 0, sleep: async () => undefined } };

  function brokenMemory() {
    let now = 1_700_000_000_000;
    let broken = true;
    const client: NexusToolClient = {
      call: async () => {
        if (broken) throw new NexusUnavailableError("mcp-remote: fetch failed");
        return { ok: true };
      },
      close: async () => undefined,
    };
    const memory = new NexusMemory({ dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined, clientFor: () => client, now: () => now, ...FAST });
    memories.push(memory);
    const call = () => memory.getClient()!.call("memory_search", { query: "x" });
    return { call, advance: (ms: number) => { now += ms; }, fix: (ok: boolean) => { broken = !ok; } };
  }

  it("says how long the wait is, and climbs 15 s, 30 s, 1 min, 2 min (the cap) only while the outage lasts", async () => {
    const m = brokenMemory();
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("waiting before trying Nexus again (next try in 15 s)");
    m.advance(15 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 30 s)");
    m.advance(30 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 1 min)");
    m.advance(60 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 2 min)");
    // Still down at the end of the longest wait: stays at 2 minutes, does not climb.
    m.advance(120 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 2 min)");
    m.advance(120 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 2 min)");
  });

  it("the wait never passes two minutes however long Nexus stays down, and names the cause", async () => {
    const m = brokenMemory();
    for (let i = 0; i < 12; i += 1) {
      await expect(m.call()).rejects.toThrow("fetch failed");
      m.advance(120 * SEC);
    }
    const error = await m.call().catch((e: unknown) => e as Error);
    expect(error.message).toMatch(/could not reach Nexus \(unreachable\)/);
    await expect(m.call()).rejects.toThrow(/next try in 2 min/);
  });

  it("does not trip on one failed initialize, and trips after the retry fails too", async () => {
    let now = 1_700_000_000_000;
    let n = 0;
    const flaky: NexusToolClient = {
      call: async () => {
        n += 1;
        if (n === 1) throw new NexusInitializeError("initialize failed");
        return { ok: true };
      },
      close: async () => undefined,
    };
    const memory = new NexusMemory({ dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined, clientFor: () => flaky, now: () => now, ...FAST });
    memories.push(memory);
    const call = () => memory.getClient()!.call("memory_search", { query: "x" });
    await expect(call()).resolves.toEqual({ ok: true });
    expect(n).toBe(2);
    await expect(call()).resolves.toEqual({ ok: true });

    let m = 0;
    const dead: NexusToolClient = {
      call: async () => {
        m += 1;
        throw new NexusInitializeError("initialize failed");
      },
      close: async () => undefined,
    };
    const blocked = new NexusMemory({ dataDir: dir, config: () => cfg, mdm: () => mdm, env: {}, platform: "darwin", log: () => undefined, clientFor: () => dead, now: () => now, ...FAST });
    memories.push(blocked);
    const deadCall = () => blocked.getClient()!.call("memory_search", { query: "x" });
    await expect(deadCall()).rejects.toThrow("initialize failed");
    expect(m).toBe(2);
    await expect(deadCall()).rejects.toThrow("waiting before trying Nexus again");
    expect(m).toBe(2);
  });

  it("treats a lone blip after a quiet spell as a new outage: 15 seconds, not two minutes", async () => {
    const m = brokenMemory();
    for (const wait of [15, 30, 60, 120]) {
      await expect(m.call()).rejects.toThrow("fetch failed");
      m.advance(wait * SEC);
    }
    m.advance(60 * 60 * SEC);
    await expect(m.call()).rejects.toThrow("fetch failed");
    await expect(m.call()).rejects.toThrow("(next try in 15 s)");
    m.advance(15 * SEC);
    m.fix(true);
    await expect(m.call()).resolves.toEqual({ ok: true });
  });
});
