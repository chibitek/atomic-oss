// Claude Code's side, end to end: the stdio MCP server in assistant mode
// (ATOMIC_ASSISTANT_TOKEN_FILE), a real Atomic server, the fake engine.
// start_thread to Chibi, wait_thread for the reply, attribution in the
// transcript and the bot's prompt, and revocation while connected.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";
import { waitForExit } from "./testing/cleanup.ts";

const scratch = mkdtempSync(join(tmpdir(), "omb-assistant-prompts-"));
const prompts = join(scratch, "prompts.jsonl");
// Absent: the fake engine answers at once. "slow": it works until stopped.
const modeFile = join(scratch, "mode");
let fixture: VerificationServer;
let base = "";
let chief: { id: string; threadId: string };
let assistantId = "";
let tokenFile = "";
let mcp: ChildProcessWithoutNullStreams;
let nextId = 1;
const pending = new Map<number, (message: any) => void>();

const api = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: response.status, body: await response.json() as any };
};

function rpc(method: string, params: unknown): Promise<any> {
  const id = nextId++;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
  });
}
async function tool(name: string, args: Record<string, unknown> = {}) {
  const response = await rpc("tools/call", { name, arguments: args });
  if (response.error) return { error: response.error.message as string };
  return { isError: Boolean(response.result.isError), text: response.result.content[0].text as string, data: response.result.structuredContent };
}

beforeAll(async () => {
  fixture = await launchVerificationServer({
    ...process.env,
    FAKE_CLAUDE_PROMPTS: prompts,
    FAKE_CLAUDE_REPLIES: JSON.stringify(["Three things are due this week."]),
    FAKE_CLAUDE_MODE_FILE: modeFile,
    FAKE_CLAUDE_SLOW_FINISH_GATE: join(scratch, "never-opens"),
  });
  base = fixture.info.url;
  // Chibi is built in: the fresh data folder already has it as General's Chief.
  const created = (await api("GET", "/api/bots?messages=0")).body.bots.find((bot: any) => bot.builtin === "chibi");
  expect(created).toMatchObject({ name: "Chibi", chiefOfStaff: true });
  expect((await api("PATCH", `/api/bots/${created.id}`, {
    modelSelection: { instanceId: "claude", model: "claude-sonnet-5" },
    requireAvailableModel: true,
  })).status).toBe(200);
  chief = created;
  // The one-click setup: a token file, and Atomic in Claude Code's user
  // config (the fixture's own ~/.claude.json). Start the server exactly as
  // Claude Code would, from that entry.
  const connected = await api("POST", "/api/assistants/claude-code/connect", {});
  expect(connected.status).toBe(201);
  expect(connected.body.method).toBe("file");
  expect(JSON.stringify(connected.body)).not.toMatch(/omb_asst_/);
  assistantId = connected.body.assistant.id;
  const claudeJson = readFileSync(join(fixture.info.dataDir, ".claude.json"), "utf8");
  expect(claudeJson).not.toMatch(/omb_asst_/);
  const entry = JSON.parse(claudeJson).mcpServers.atomic;
  expect(entry.env.OMB_PORT).toBe(new URL(base).port);
  tokenFile = entry.env.ATOMIC_ASSISTANT_TOKEN_FILE;

  mcp = spawn(entry.command, entry.args, {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...entry.env },
    stdio: ["pipe", "pipe", "pipe"],
  });
  createInterface({ input: mcp.stdout }).on("line", (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "claude-code", version: "test" } });
  expect(init.result.instructions).toMatch(/cannot approve/);
}, 30_000);

afterAll(async () => {
  if (mcp) {
    mcp.stdin.end();
    await waitForExit(mcp);
  }
  await fixture?.close();
});

describe("Claude Code through the assistant MCP", () => {
  it("offers only the assistant tools", async () => {
    const listed = await rpc("tools/list", {});
    const names = listed.result.tools.map((entry: any) => entry.name).sort();
    expect(names).toEqual(["atomic_engine", "list_bots", "list_rooms", "list_routines", "post_to_room", "read_image", "read_thread", "send_to_thread", "start_thread", "stop_thread", "wait_thread"]);
  });

  it("delegates to Chibi and reads the reply: start_thread then wait_thread", async () => {
    const started = await tool("start_thread", { bot: "Chibi", message: "Summarize what is due in Mochii this week and report back", title: "Due this week" });
    expect(started.isError).toBe(false);
    expect(started.data).toMatchObject({ bot_id: chief.id, bot_name: "Chibi" });
    const threadId = started.data.thread_id;
    expect(threadId).not.toBe(chief.threadId);

    const waited = await tool("wait_thread", { bot: "chibi", thread_id: threadId, timeout_seconds: 30 });
    expect(waited.data).toMatchObject({ status: "settled", reply: "Three things are due this week." });

    // Transcript: the line is Claude Code's, not the person's.
    const page = await api("GET", `/api/threads/${threadId}/messages?limit=20`);
    const ask = page.body.messages.find((message: any) => message.role === "user");
    expect(ask.sender).toEqual({ name: "Claude Code", id: `assistant:${assistantId}` });
    expect(ask.text).toBe("Summarize what is due in Mochii this week and report back");
    // The bot was told who typed it.
    const sent = readFileSync(prompts, "utf8").trim().split("\n").map((line) => JSON.stringify(JSON.parse(line)));
    expect(sent.some((prompt) => /sent by Claude Code/.test(prompt) && prompt.includes("Summarize what is due in Mochii"))).toBe(true);

    // The person's selected thread did not move.
    const bots = (await api("GET", "/api/bots?messages=0")).body.bots;
    expect(bots.find((bot: any) => bot.id === chief.id).threadId).toBe(chief.threadId);

    const read = await tool("read_thread", { bot: chief.id, thread_id: threadId });
    expect(read.data.messages.some((message: any) => message.text === "Three things are due this week.")).toBe(true);
    expect(read.data.messages.find((message: any) => message.role === "user").sender).toEqual({ name: "Claude Code", id: `assistant:${assistantId}` });
  });

  it("sends images with a message and reads them back by id", async () => {
    const refusedEmpty = (result: { isError?: boolean; error?: string }) => Boolean(result.isError || result.error);
    const png = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
    const started = await tool("start_thread", {
      bot: "Chibi", message: "What is on this screen?",
      images: [{ name: "screen.png", mime_type: "image/png", data_base64: png.toString("base64") }],
    });
    expect(started.isError).toBe(false);
    const threadId = started.data.thread_id;
    const waited = await tool("wait_thread", { bot: "Chibi", thread_id: threadId, timeout_seconds: 30 });
    expect(waited.data.status).toBe("settled");
    expect(String(waited.data.reply ?? "")).not.toMatch(/^\[digest\]/);
    const read = await tool("read_thread", { bot: "Chibi", thread_id: threadId });
    const ask = read.data.messages.find((message: any) => message.role === "user");
    expect(ask.images).toEqual([expect.objectContaining({ name: "screen.png", mime: "image/png", size: png.byteLength })]);
    const image = await tool("read_image", { thread_id: threadId, image_id: ask.images[0].id });
    expect(image.data).toMatchObject({ name: "screen.png", mime_type: "image/png", size: png.byteLength });
    expect(Buffer.from(image.data.data_base64, "base64")).toEqual(png);
    // An image id from this thread does not open through another one.
    const elsewhere = await tool("read_image", { thread_id: chief.threadId, image_id: ask.images[0].id });
    expect(Boolean(elsewhere.isError || elsewhere.error)).toBe(true);
    const alone = await tool("send_to_thread", { bot: "Chibi", thread_id: threadId, message: "", images: [{ mime_type: "image/png", data_base64: png.toString("base64") }] });
    expect(alone.isError).toBe(false);
    expect((await tool("wait_thread", { bot: "Chibi", thread_id: threadId, timeout_seconds: 30 })).data.status).toBe("settled");
    expect(refusedEmpty(await tool("send_to_thread", { bot: "Chibi", thread_id: threadId, message: "" }))).toBe(true);
    const tooMany = await tool("send_to_thread", {
      bot: "Chibi", thread_id: threadId, message: "more",
      images: Array.from({ length: 5 }, () => ({ mime_type: "image/png", data_base64: png.toString("base64") })),
    });
    expect(Boolean(tooMany.isError || tooMany.error)).toBe(true);
  });

  it("stops a working thread: stop_thread, then wait_thread says interrupted", async () => {
    writeFileSync(modeFile, "slow");
    try {
      const started = await tool("start_thread", { bot: "Chibi", message: "Audit every repo, slowly" });
      const threadId = started.data.thread_id;
      const busy = async () => (await tool("list_bots")).data.bots.find((bot: any) => bot.id === chief.id)
        .tasks.find((task: any) => task.taskId === threadId)?.busy;
      await expect.poll(busy, { timeout: 15_000 }).toBe(true);
      const early = await tool("wait_thread", { bot: "Chibi", thread_id: threadId, timeout_seconds: 1 });
      expect(early.data.status).toBe("timed-out");

      const refused = (result: { isError?: boolean; error?: string }) => Boolean(result.isError || result.error);
      expect(refused(await tool("stop_thread", { bot: "Chibi", thread_id: "not/an-id" }))).toBe(true);
      const stopped = await tool("stop_thread", { bot: "Chibi", thread_id: threadId });
      expect(stopped.data).toEqual({ bot_id: chief.id, thread_id: threadId, was_working: true });
      const waited = await tool("wait_thread", { bot: "Chibi", thread_id: threadId, timeout_seconds: 30 });
      expect(waited.data).toMatchObject({ status: "interrupted", thread_id: threadId });
      const read = await tool("read_thread", { bot: "Chibi", thread_id: threadId });
      expect(read.data.messages.findLast((message: any) => message.role === "user")).toMatchObject({ requestCancelled: true });
      expect((await tool("stop_thread", { bot: "Chibi", thread_id: threadId })).data.was_working).toBe(false);
      // Another bot's name with this thread reaches nothing.
      const scout = (await api("POST", "/api/bots", { name: "Scout", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } })).body.bot;
      const crossed = await tool("stop_thread", { bot: scout.id, thread_id: threadId });
      expect(refused(crossed)).toBe(true);
      expect(crossed.text ?? crossed.error).toMatch(/no such conversation/);
    } finally {
      rmSync(modeFile, { force: true });
    }
  });

  it("lists routines and rooms without reaching anything else", async () => {
    expect((await tool("list_routines")).data).toHaveProperty("routines");
    expect((await tool("list_rooms")).data).toHaveProperty("rooms");
    expect((await tool("create_bot", { name: "X" })).error).toMatch(/Unknown tool/);
  });

  it("offers create_bot once its switch is on", async () => {
    await api("PATCH", `/api/assistants/${assistantId}`, { allowCreate: true });
    // Each tools/list reads the switch again.
    const probe = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../scripts/mcp-server.ts", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OMB_PORT: new URL(base).port, ATOMIC_ASSISTANT_TOKEN_FILE: tokenFile },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: probe.stdout });
    const reply = new Promise<any>((resolve) => lines.once("line", (line) => resolve(JSON.parse(line))));
    probe.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })}\n`);
    const names = (await reply).result.tools.map((entry: any) => entry.name);
    expect(names).toEqual(expect.arrayContaining(["create_bot", "create_room"]));
    probe.stdin.end();
    await waitForExit(probe);
    await api("PATCH", `/api/assistants/${assistantId}`, { allowCreate: false });
  });

  // POSIX permission bits; on Windows readAssistantToken relies on the profile ACL.
  it.skipIf(process.platform === "win32")("refuses a token file others can read", async () => {
    const loose = join(mkdtempSync(join(tmpdir(), "omb-loose-")), "t.token");
    writeFileSync(loose, readFileSync(tokenFile, "utf8"));
    chmodSync(loose, 0o644);
    const probe = spawn(process.execPath, ["--experimental-strip-types", fileURLToPath(new URL("../scripts/mcp-server.ts", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OMB_PORT: new URL(base).port, ATOMIC_ASSISTANT_TOKEN_FILE: loose },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: probe.stdout });
    const reply = new Promise<any>((resolve) => lines.once("line", (line) => resolve(JSON.parse(line))));
    probe.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_bots", arguments: {} } })}\n`);
    const response = await reply;
    expect(response.result.isError).toBe(true);
    expect(response.result.content[0].text).toMatch(/chmod 600/);
    probe.stdin.end();
    await waitForExit(probe);
  });

  it("stops working as soon as Atomic disconnects it", async () => {
    expect((await api("POST", `/api/assistants/${assistantId}/revoke`)).status).toBe(200);
    expect(existsSync(tokenFile)).toBe(false);
    const after = await tool("list_bots");
    expect(after.isError).toBe(true);
    // and Atomic is gone from Claude Code's config
    expect(JSON.parse(readFileSync(join(fixture.info.dataDir, ".claude.json"), "utf8")).mcpServers.atomic).toBeUndefined();
  });

  it("connects a code editor with its own token, and disconnecting removes only that editor", async () => {
    const listed = (await api("GET", "/api/assistants")).body.editors.map((editor: { id: string }) => editor.id);
    // Xcode's coding assistant exists only on macOS.
    const xcode = process.platform === "darwin" ? ["xcode"] : [];
    expect(listed).toEqual(["vscode", "cursor", "windsurf", "antigravity", "antigravity-ide", ...xcode, "opencode", "codex"]);
    const connected = await api("POST", "/api/assistants/editors/cursor/connect", {});
    expect(connected.status).toBe(201);
    expect(JSON.stringify(connected.body)).not.toMatch(/omb_asst_/);
    const cursorConfig = join(fixture.info.dataDir, ".cursor", "mcp.json");
    const entry = JSON.parse(readFileSync(cursorConfig, "utf8")).mcpServers.atomic;
    expect(readFileSync(cursorConfig, "utf8")).not.toMatch(/omb_asst_/);
    const probe = spawn(entry.command, entry.args, { env: { PATH: process.env.PATH, HOME: process.env.HOME, ...entry.env }, stdio: ["pipe", "pipe", "inherit"] });
    const lines = createInterface({ input: probe.stdout! });
    const replies = new Map<number, (value: any) => void>();
    lines.on("line", (line) => { const message = JSON.parse(line); replies.get(message.id)?.(message); });
    const ask = (id: number, method: string, params: unknown) => new Promise<any>((resolve) => { replies.set(id, resolve); probe.stdin!.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
    await ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "cursor", version: "1" } });
    const bots = await ask(2, "tools/call", { name: "list_bots", arguments: {} });
    expect(bots.result.isError).toBeFalsy();
    probe.kill();
    await waitForExit(probe);
    expect((await api("POST", `/api/assistants/${connected.body.assistant.id}/revoke`)).status).toBe(200);
    expect(JSON.parse(readFileSync(cursorConfig, "utf8")).mcpServers.atomic).toBeUndefined();
  });
});
