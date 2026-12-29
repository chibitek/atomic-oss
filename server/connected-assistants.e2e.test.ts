// A connected assistant (Claude Code) against a real server and the fake
// engine: what its token reaches, how its messages are attributed, what the
// audit log records, and that revoking it is immediate.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";
import { recentAssistantAudit } from "./connected-assistants.ts";

let fixture: VerificationServer;
let base = "";
let token = "";
let assistantId = "";
let bot: { id: string; threadId: string };
let other: { id: string; threadId: string };
// Absent: the fake engine answers at once. "slow": it works until stopped.
const modeFile = join(mkdtempSync(join(tmpdir(), "omb-assistant-mode-")), "mode");

const api = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() as any };
};
const asAssistant = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  api(method, path, body, { authorization: `Bearer ${token}`, ...headers });

async function settled(threadId: string, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const page = await asAssistant("GET", `/api/threads/${threadId}/messages?limit=20`);
    const replied = page.body.messages.some((message: any) => message.role === "bot" && message.kind === "text" && message.text);
    const state = (await asAssistant("GET", "/api/bots?messages=0")).body.bots.find((candidate: any) => candidate.id === bot.id);
    const task = state.tasks.find((candidate: any) => candidate.threadId === threadId);
    if (replied && !task?.busy) return page.body.messages;
    if (Date.now() > deadline) throw new Error(`thread ${threadId} did not settle`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

beforeAll(async () => {
  fixture = await launchVerificationServer({ FAKE_CLAUDE_MODE_FILE: modeFile, FAKE_CLAUDE_SLOW_FINISH_GATE: join(tmpdir(), "omb-assistant-never-opens") });
  base = fixture.info.url;
  bot = (await api("POST", "/api/bots", {
    name: "Chibi",
    modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    requireAvailableModel: true,
  })).body.bot;
  other = (await api("POST", "/api/bots", {
    name: "Scout",
    modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    requireAvailableModel: true,
  })).body.bot;
  const connected = await api("POST", "/api/assistants", { label: "Claude Code" });
  expect(connected.status).toBe(201);
  expect(JSON.stringify(connected.body)).not.toMatch(/omb_asst_/); // the token never crosses HTTP
  assistantId = connected.body.assistant.id;
  token = readFileSync(connected.body.tokenFile, "utf8").trim();
}, 30_000);

afterAll(async () => {
  await fixture?.close();
});

describe("connected assistant over HTTP", () => {
  it("reaches Atomic's model source (atomic/auto) with its token, and nothing reaches it without one", async () => {
    const listed = await asAssistant("GET", "/api/v1/models");
    expect(listed.status).toBe(200);
    expect(listed.body.data[0]).toMatchObject({ id: "atomic/auto", display_name: "Atomic Engine (Auto)" });
    expect((await api("GET", "/api/v1/models")).status).toBe(401);
    // A model call never reaches a Claude or ChatGPT sign-in: unknown models are refused.
    expect((await asAssistant("POST", "/api/v1/responses", { model: "claude-sonnet-5", input: "hi" })).status).toBe(404);
  });

  it("opens a thread beside the person's and talks as Claude Code", async () => {
    const created = await asAssistant("POST", `/api/bots/${bot.id}/tasks`, { title: "From Claude Code" });
    expect(created.status).toBe(201);
    const threadId = created.body.task.threadId;
    // the person's selected thread did not move
    expect(created.body.bot.threadId).toBe(bot.threadId);

    const sent = await asAssistant("POST", `/api/bots/${bot.id}/messages`, { text: "Summarize what is due this week", threadId });
    expect(sent.status).toBe(202);
    const messages = await settled(threadId);
    const ask = messages.find((message: any) => message.role === "user");
    expect(ask.sender).toEqual({ name: "Claude Code", id: `assistant:${assistantId}` });
    expect(messages.some((message: any) => message.role === "bot" && message.text)).toBe(true);
  });

  it("stops a working thread it can message, and reaches no other turn", async () => {
    writeFileSync(modeFile, "slow");
    try {
      const threadId = (await asAssistant("POST", `/api/bots/${bot.id}/tasks`, { title: "Long job" })).body.task.threadId;
      expect((await asAssistant("POST", `/api/bots/${bot.id}/messages`, { text: "Take your time", threadId })).status).toBe(202);
      const task = async () => (await asAssistant("GET", "/api/bots?messages=0")).body.bots
        .find((candidate: any) => candidate.id === bot.id).tasks.find((candidate: any) => candidate.threadId === threadId);
      await expect.poll(async () => (await task())?.busy, { timeout: 15_000 }).toBe(true);

      // The broad interrupt stays closed, and the thread is reachable only through its own bot.
      expect((await asAssistant("POST", `/api/bots/${bot.id}/interrupt`, { threadId })).status).toBe(403);
      expect((await asAssistant("POST", `/api/bots/${other.id}/threads/${threadId}/stop`, {})).status).toBe(404);
      const room = (await api("POST", "/api/groups", { name: "Stand-up", memberIds: [bot.id] })).body.group;
      expect((await asAssistant("POST", `/api/bots/${bot.id}/threads/${room.threadId}/stop`, {})).status).toBe(404);
      expect((await asAssistant("POST", `/api/groups/${room.id}/interrupt`, { threadId: room.threadId })).status).toBe(403);
      expect((await task()).busy).toBe(true);

      expect(await asAssistant("POST", `/api/bots/${bot.id}/threads/${threadId}/stop`, {})).toEqual({ status: 200, body: { ok: true, wasWorking: true } });
      await expect.poll(async () => (await task())?.busy, { timeout: 15_000 }).toBe(false);
      const page = await asAssistant("GET", `/api/threads/${threadId}/messages?limit=20`);
      expect(page.body.messages.findLast((message: any) => message.role === "user")).toMatchObject({ text: "Take your time", requestCancelled: true });
      // Stopping an idle thread changes nothing.
      expect(await asAssistant("POST", `/api/bots/${bot.id}/threads/${threadId}/stop`, {})).toEqual({ status: 200, body: { ok: true, wasWorking: false } });
    } finally {
      rmSync(modeFile, { force: true });
    }
  });

  it("attaches images to a thread it can write to, and reads only that thread's images", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    const upload = (botId: string, threadId: string, type = "image/png") =>
      fetch(`${base}/api/bots/${botId}/threads/${threadId}/images`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": type }, body: new Uint8Array(png) });
    const threadId = (await asAssistant("POST", `/api/bots/${bot.id}/tasks`, { title: "Screenshot" })).body.task.threadId;
    expect((await upload(other.id, threadId)).status).toBe(404);
    expect((await upload(bot.id, threadId, "image/svg+xml")).status).toBe(400);
    const saved = await (await upload(bot.id, threadId)).json() as { path: string; mime: string; bytes: number };
    expect(saved).toMatchObject({ mime: "image/png", bytes: png.byteLength });
    const id = basename(saved.path);
    // Stored, but not yet in any message of this thread: not readable through it.
    expect((await asAssistant("GET", `/api/threads/${threadId}/images/${id}?encoding=base64`)).status).toBe(404);
    expect((await asAssistant("POST", `/api/bots/${bot.id}/messages`, {
      text: `What is in this?\n\n<attached-image path="${saved.path}" name="shot.png" />`, threadId,
    })).status).toBe(202);
    await settled(threadId);
    const listed = await asAssistant("GET", `/api/threads/${threadId}/images`);
    expect(listed.body.images).toEqual([expect.objectContaining({ id, name: "shot.png", mime: "image/png", size: png.byteLength })]);
    const read = await asAssistant("GET", `/api/threads/${threadId}/images/${id}?encoding=base64`);
    expect(Buffer.from(read.body.data_base64, "base64")).toEqual(png);
    // The attachment store itself stays closed, and another thread does not lend its images.
    expect((await asAssistant("GET", `/api/attachments/${id}`)).status).toBe(403);
    expect((await fetch(`${base}/api/attachments`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "image/png" }, body: new Uint8Array(png) })).status).toBe(403);
    expect((await asAssistant("GET", `/api/threads/${bot.threadId}/images/${id}`)).status).toBe(404);
  });

  it("cannot answer cards, change settings, interrupt, or manage assistants", async () => {
    for (const [method, path, body] of [
      ["POST", `/api/bots/${bot.id}/respond`, { requestId: "r1", behavior: "allow" }],
      ["POST", `/api/threads/${bot.threadId}/respond`, { requestId: "r1", behavior: "allow" }],
      ["PUT", "/api/config", { profile: { name: "x" } }],
      ["PATCH", `/api/bots/${bot.id}`, { approvalMode: "auto" }],
      ["POST", `/api/bots/${bot.id}/interrupt`, {}],
      ["POST", "/api/assistants", { label: "Claude Code" }],
      ["POST", "/api/bots", { name: "Sneaky" }],
    ] as const) {
      expect((await asAssistant(method, path, body)).status, `${method} ${path}`).toBe(403);
    }
  });

  it("creates bots only with the switch on, and only by name and description", async () => {
    expect((await api("PATCH", `/api/assistants/${assistantId}`, { allowCreate: true })).status).toBe(200);
    expect((await asAssistant("POST", "/api/bots", { name: "Helper", approvalMode: "auto" })).status).toBe(403);
    // The owner's saved new-bot defaults are theirs, not the assistant's.
    expect((await api("PUT", "/api/config", { newBotDefaults: { profile: { description: "from the owner's defaults", approvalMode: "auto" } } })).status).toBe(200);
    const made = await asAssistant("POST", "/api/bots", { name: "Helper", title: "Research" });
    expect(made.status).toBe(201);
    expect(made.body.bot.autoApprove).not.toBe(true);
    expect(made.body.bot.description ?? "").not.toContain("owner's defaults");
    const mine = await api("POST", "/api/bots", { name: "Owner's", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } });
    expect(mine.body.bot.description).toBe("from the owner's defaults");
    await api("PATCH", `/api/assistants/${assistantId}`, { allowCreate: false });
    expect((await asAssistant("POST", "/api/bots", { name: "Again" })).status).toBe(403);
  });

  it("is refused with a browser Origin", async () => {
    expect((await asAssistant("GET", "/api/bots", undefined, { origin: base })).status).toBe(403);
  });

  it("audits allowed and refused calls, then stops at once when revoked", async () => {
    expect((await api("POST", `/api/assistants/${assistantId}/revoke`)).status).toBe(200);
    expect((await asAssistant("GET", "/api/bots")).status).toBe(401);
    // audit rows are appended after each response finishes
    await new Promise((resolve) => setTimeout(resolve, 300));
    const rows = recentAssistantAudit(fixture.info.dataDir, 100);
    expect(rows.some((row) => row.path === `/api/bots/${bot.id}/messages` && row.allowed && row.status === 202)).toBe(true);
    expect(rows.some((row) => row.path === `/api/bots/${bot.id}/respond` && row.assistantId === assistantId && !row.allowed && row.status === 403)).toBe(true);
    expect(rows.some((row) => /^\/api\/bots\/[\w-]+\/threads\/[\w-]+\/stop$/.test(row.path) && row.assistantId === assistantId && row.allowed && row.status === 200)).toBe(true);
    expect(rows[0]).toMatchObject({ assistantId: "unknown", status: 401, allowed: false });
    expect(JSON.stringify(rows)).not.toContain("Summarize what is due");
    const listed = await api("GET", "/api/assistants");
    expect(listed.body.assistants[0].revokedAt).toBeTypeOf("number");
  });
});
