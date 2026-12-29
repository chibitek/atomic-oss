// A file upload must never hold up, fail or pause any other Nexus call. On
// Dec 23, 2026 one 8.7 MB image did exactly that: every call shared one
// bridge and one wait, so the file's failures became "Nexus is not available"
// for memory search, the read-back, About me and the relay.
//
// These tests run real stdio children standing in for the mcp-remote bridge,
// one per lane, and a file upload that is never answered.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AppConfig } from "../config.ts";
import type { McpServerSpec } from "../contracts.ts";
import { NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NexusMemory } from "./index.ts";
import { NexusLanes } from "./lane-clients.ts";
import { NexusOutbox } from "./outbox.ts";

/** A stdio MCP server standing in for the mcp-remote bridge:
 *  STARTS_FILE      one line (the pid) appended per process start
 *  SILENT_TOOLS     tools (comma separated) that are never answered
 * Every answer names the process that gave it and what it was started with. */
const BRIDGE = `
const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
appendFileSync(process.env.STARTS_FILE, process.pid + "\\n");
const silent = (process.env.SILENT_TOOLS || "").split(",");
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...body }) + "\\n");
  if (frame.method === "initialize") send({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-bridge", version: "1" } } });
  else if (frame.method === "ping") send({ result: {} });
  else if (frame.method !== "tools/call" || silent.includes(frame.params.name)) return;
  else send({ result: { content: [{ type: "text", text: JSON.stringify({
    success: true, pid: process.pid, tool: frame.params.name,
    stdin_max: process.env.ATOMIC_MCP_STDIN_MAX_BYTES || null, no_browser: process.env.ATOMIC_MCP_NO_BROWSER || null,
  }) }] } });
});
`;

const dirs: string[] = [];
const closers: Array<() => unknown> = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const close of closers.splice(0)) await Promise.resolve(close()).catch(() => undefined);
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nexus-lanes-"));
  dirs.push(dir);
  return dir;
}

/** A fake bridge on disk. `bundled` puts it where Atomic's own bridge lives
 * (…/mcp-remote/proxy.js), so it is started the way the real one is. */
function fakeBridge(env: Record<string, string> = {}, bundled = false) {
  const dir = tempDir();
  const script = bundled ? join(dir, "mcp-remote", "proxy.js") : join(dir, "bridge.cjs");
  if (bundled) mkdirSync(join(dir, "mcp-remote"));
  writeFileSync(script, BRIDGE);
  const startsFile = join(dir, "starts.txt");
  writeFileSync(startsFile, "");
  const spec: McpServerSpec = { command: process.execPath, args: bundled ? [script, "https://nexus.example.test/mcp"] : [script], env: { STARTS_FILE: startsFile, ...env } };
  return { spec, starts: () => readFileSync(startsFile, "utf8").trim().split("\n").filter(Boolean).length };
}

function lanesOn(env: Record<string, string> = {}, options: { bundled?: boolean; bulkIdleMs?: number } = {}) {
  const { spec, starts } = fakeBridge(env, options.bundled);
  const clock = { t: 1_800_000_000_000 };
  const logs: string[] = [];
  const lanes = new NexusLanes({
    spec: () => spec, now: () => clock.t, log: (line) => logs.push(line),
    retry: { random: () => 0, sleep: async () => undefined }, bulkIdleMs: options.bulkIdleMs,
  });
  closers.push(() => lanes.close());
  return { lanes, client: lanes.client()!, starts, clock, logs };
}

/** Follows a call without awaiting it, so a test can ask whether it is still running. */
function follow(call: Promise<unknown>): { state: "running" | "answered" | "failed"; error?: unknown } {
  const seen: { state: "running" | "answered" | "failed"; error?: unknown } = { state: "running" };
  call.then(() => { seen.state = "answered"; }, (error: unknown) => { seen.state = "failed"; seen.error = error; });
  return seen;
}

/** Waits on the real clock (setImmediate and performance.now are never faked). */
async function until(what: string, done: () => boolean, withinMs = 10_000): Promise<void> {
  const deadline = performance.now() + withinMs;
  while (!done()) {
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise<void>((next) => setImmediate(next));
  }
}

const INTERACTIVE_CALLS: Array<[string, Record<string, unknown>]> = [
  ["memory_search", { query: "what did we decide", scope: "work", limit: 8 }],
  ["memory_list", { scope: "all", limit: 50 }],
  ["about_me_get", {}],
  ["relay_inbox", { bot_id: "bot-sample" }],
  ["files_get", { id: "f-1" }],
  ["memory_write", { layer: "journal", title: "a note", content: "saved while a file uploads" }],
];

describe("a file upload that Nexus never answers", () => {
  it("leaves every other call answering on its own bridge, and only the file-transfer bridge is restarted", async () => {
    const { client, lanes, starts, clock, logs } = lanesOn({ SILENT_TOOLS: "files_write" });

    const first = await client.call("memory_search", { query: "q" }, 5_000);
    // Nothing has moved a file yet, so there is no file-transfer bridge.
    expect(starts()).toBe(1);
    const pull = await client.call("paw_pull", { have: {} }, 5_000);
    expect(starts()).toBe(2);
    expect(pull.pid).not.toBe(first.pid);

    const upload = follow(client.call("files_write", { filename: "shot.png", content_base64: "QUJD" }, 1_500));
    for (const [tool, args] of INTERACTIVE_CALLS) {
      const asked = performance.now();
      const answer = await client.call(tool, args, 5_000);
      expect(answer).toMatchObject({ success: true, tool, pid: first.pid });
      expect(performance.now() - asked).toBeLessThan(1_000);
    }
    expect(upload.state).toBe("running");
    expect(lanes.link(clock.t)).toEqual({ state: "connected", cause: null, retryInMs: 0, transfers: { state: "ok", cause: null, retryInMs: 0 } });

    await until("the upload to run out of time", () => upload.state !== "running");
    expect(upload.error).toBeInstanceOf(NexusUnavailableError);
    expect(upload.error).toMatchObject({ kind: "timeout" });

    // Nexus is still "connected": the wait that started belongs to file transfers alone.
    const link = lanes.link(clock.t);
    expect(link).toMatchObject({ state: "connected", cause: null, retryInMs: 0, transfers: { state: "waiting" } });
    expect(link.transfers.cause).toMatch(/did not answer in time/);
    expect(lanes.backoff("interactive").remainingMs(clock.t)).toBe(0);
    expect(lanes.backoff("interactive").readsPausedMs(clock.t)).toBe(0);
    expect(lanes.backoff("bulk").remainingMs(clock.t)).toBeGreaterThan(0);
    for (const [tool, args] of INTERACTIVE_CALLS) expect(await client.call(tool, args, 5_000)).toMatchObject({ success: true, pid: first.pid });

    // Another transfer inside that wait is refused, and says it is about files.
    await expect(client.call("paw_push", { files: [] }, 5_000)).rejects.toThrow(/waiting before sending files to Nexus again/);
    expect(starts()).toBe(2);

    // After the wait the next transfer starts a fresh file-transfer bridge. The interactive one never restarted.
    clock.t += 16_000;
    const again = await client.call("paw_pull", { have: {} }, 5_000);
    expect(again.pid).not.toBe(pull.pid);
    expect(again.pid).not.toBe(first.pid);
    expect(starts()).toBe(3);
    expect(await client.call("memory_search", { query: "q" }, 5_000)).toMatchObject({ pid: first.pid });

    const log = logs.join("\n");
    expect(log).toMatch(/file transfers: bridge started \(connected in \d+ ms\)/);
    expect(log).toMatch(/file transfers: files_write \(0\.0 MB\) did not finish in [\d.]+ s; stopping the file-transfer bridge/);
    expect(log).toMatch(/file transfers: bridge stopped \(a transfer ran out of time\) after [\d.]+ s, 1 call, 0\.0 MB sent/);
    expect(log).not.toMatch(/token|Bearer/i);
  });

  it("sends one transfer at a time, and a transfer waiting its turn is not timed while it waits", async () => {
    const { client } = lanesOn({ SILENT_TOOLS: "files_write" });
    const stuck = follow(client.call("files_write", { filename: "a.png", content_base64: "QUJD" }, 2_500));
    // Asked for at the same moment with far less time than the stuck upload takes.
    const behind = client.call("paw_pull", { have: {} }, 1_500);
    await until("the stuck upload to end", () => stuck.state !== "running");
    await expect(behind).resolves.toMatchObject({ success: true, tool: "paw_pull" });
  });
});

describe("the file-transfer bridge", () => {
  it("is not started until a transfer is due, and is stopped after a quiet spell", async () => {
    const { client, starts, logs } = lanesOn({}, { bulkIdleMs: 150 });
    const first = await client.call("memory_search", { query: "q" }, 5_000);
    await client.call("about_me_get", {}, 5_000);
    expect(starts()).toBe(1);
    expect(logs.join("\n")).not.toMatch(/file transfers/);

    const upload = await client.call("files_write", { filename: "note.md", content_base64: "aGVsbG8=" }, 5_000);
    expect(starts()).toBe(2);
    expect(upload.pid).not.toBe(first.pid);
    expect(logs.join("\n")).toMatch(/file transfers: bridge started/);

    await until("the quiet file-transfer bridge to stop", () => /file transfers: bridge stopped \(idle\)/.test(logs.join("\n")));
    expect(logs.join("\n")).toMatch(/bridge stopped \(idle\) after [\d.]+ s, 1 call, 0\.0 MB sent/);
    // The interactive bridge is untouched, and the next transfer starts a new one.
    expect(await client.call("memory_search", { query: "q" }, 5_000)).toMatchObject({ pid: first.pid });
    expect(starts()).toBe(2);
    const next = await client.call("paw_pull", { have: {} }, 5_000);
    expect(next.pid).not.toBe(upload.pid);
    expect(starts()).toBe(3);
  });

  it("is Atomic's own bridge started to read a 40 MiB line and never to open a browser; the interactive one is started unchanged", async () => {
    const { client } = lanesOn({}, { bundled: true });
    expect(await client.call("memory_search", { query: "q" }, 5_000)).toMatchObject({ stdin_max: null, no_browser: null });
    expect(await client.call("files_write", { filename: "note.md", content_base64: "aGVsbG8=" }, 5_000)).toMatchObject({ stdin_max: "41943040", no_browser: "1" });
  });

  it("is never handed a call longer than it reads: that file is refused here, and no bridge is started for it", async () => {
    const { client, starts, lanes, clock } = lanesOn({}, { bundled: true });
    const tooLong = "A".repeat(40 * 1024 * 1024);
    const error = await client.call("files_write", { filename: "huge.bin", content_base64: tooLong }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NexusRejectedError);
    expect((error as Error).message).toMatch(/files_write is 41\.9 MB in one call, more than the Nexus sign-in bridge on this computer can carry \(41\.7 MB\)/);
    expect(starts()).toBe(0);
    // A refused file is not Nexus being unavailable, on either lane.
    expect(lanes.link(clock.t)).toMatchObject({ state: "connected", transfers: { state: "ok" } });
  });

  it("an mcp-remote that is not Atomic's own reads 10 MiB, so the 8.7 MB image is refused before it can end that bridge", async () => {
    const logs: string[] = [];
    const lanes = new NexusLanes({
      spec: () => ({ command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://nexus.example.test/mcp"], env: {} }),
      now: () => 1_800_000_000_000, log: (line) => logs.push(line),
    });
    const image = "A".repeat(4 * Math.ceil(8_726_449 / 3));
    // Refused before anything is started: npx is never run.
    await expect(lanes.client()!.call("files_write", { filename: "shot.png", content_base64: image })).rejects.toBeInstanceOf(NexusRejectedError);
    expect(logs).toEqual([]);
  });
});

describe("the outbox while a file is slow", () => {
  /** A client whose files_write waits until the test lets it go. */
  function slowFiles() {
    const sent: string[] = [];
    const waiting: Array<{ name: string; finish: (error?: Error) => void }> = [];
    const client: NexusToolClient = {
      call(tool, args) {
        const name = String(args.title ?? args.filename);
        if (tool !== "files_write") {
          sent.push(name);
          return Promise.resolve({ success: true });
        }
        return new Promise((resolve, reject) => {
          waiting.push({ name, finish: (error) => { if (error) reject(error); else { sent.push(name); resolve({ success: true }); } } });
        });
      },
      close: async () => undefined,
    };
    return { client, sent, waiting };
  }

  it("sends the small writes queued behind it at once, in their order, and one file at a time", async () => {
    const { client, sent, waiting } = slowFiles();
    const outbox = new NexusOutbox(tempDir(), () => 1_800_000_000_000);
    outbox.enqueue({ key: "file:1", tool: "files_write", args: { filename: "first.png" }, bytes: Buffer.alloc(2_048, 7) });
    outbox.enqueue({ key: "m:1", tool: "memory_write", args: { title: "note one" } });
    outbox.enqueue({ key: "file:2", tool: "files_write", args: { filename: "second.png" }, bytes: Buffer.alloc(2_048, 7) });
    outbox.enqueue({ key: "m:2", tool: "memory_write", args: { title: "note two" } });

    const drained = outbox.drain(client);
    await until("both notes to be sent", () => sent.length === 2, 2_000);
    expect(sent).toEqual(["note one", "note two"]);
    // The first file is still uploading; the second has not been started behind it.
    expect(waiting.map((file) => file.name)).toEqual(["first.png"]);
    expect(outbox.sending("bulk")).toBe(true);
    expect(outbox.sending("interactive")).toBe(false);
    expect(outbox.status()).toMatchObject({ pending: 2, lastError: null, uploads: { waiting: 2, lastError: null } });
    expect(outbox.nextDueAt("interactive")).toBeNull();

    waiting[0]!.finish();
    await until("the second file to start", () => waiting.length === 2, 2_000);
    waiting[1]!.finish();
    expect(await drained).toBe(4);
    expect(sent).toEqual(["note one", "note two", "first.png", "second.png"]);
    expect(outbox.status()).toMatchObject({ pending: 0, uploads: { waiting: 0, lastError: null } });
  });

  it("reports a file that cannot be uploaded as an upload problem, not as a problem with Nexus", async () => {
    const { client, waiting } = slowFiles();
    const outbox = new NexusOutbox(tempDir(), () => 1_800_000_000_000);
    outbox.enqueue({ key: "file:1", tool: "files_write", args: { filename: "first.png" }, bytes: Buffer.alloc(2_048, 7) });
    outbox.enqueue({ key: "m:1", tool: "memory_write", args: { title: "note one" } });
    const drained = outbox.drain(client);
    await until("the file to start", () => waiting.length === 1, 2_000);
    waiting[0]!.finish(new NexusUnavailableError("Nexus did not answer tools/call in time", "timeout"));
    expect(await drained).toBe(1);

    const status = outbox.status();
    expect(status).toMatchObject({ pending: 1, lastError: null, uploads: { waiting: 1 } });
    expect(status.uploads.lastError).toMatch(/did not answer in time/);
    // The file keeps its place and its retry; nothing else is waiting on it.
    expect(outbox.pending()).toMatchObject([{ key: "file:1", attempts: 1 }]);
    expect(outbox.nextDueAt("bulk")).toBeGreaterThan(1_800_000_000_000);
  });

  it("a small write that fails holds back only the small writes behind it", async () => {
    const outbox = new NexusOutbox(tempDir(), () => 1_800_000_000_000);
    const sent: string[] = [];
    const client: NexusToolClient = {
      async call(tool, args) {
        if (tool === "memory_write") throw new NexusUnavailableError("fetch failed", "unreachable");
        sent.push(String(args.filename));
        return { success: true };
      },
      close: async () => undefined,
    };
    outbox.enqueue({ key: "m:1", tool: "memory_write", args: { title: "note one" } });
    outbox.enqueue({ key: "m:2", tool: "memory_write", args: { title: "note two" } });
    outbox.enqueue({ key: "file:1", tool: "files_write", args: { filename: "first.png" }, bytes: Buffer.alloc(16, 7) });
    expect(await outbox.drain(client)).toBe(1);
    expect(sent).toEqual(["first.png"]);
    expect(outbox.pending().map((item) => [item.key, item.attempts])).toEqual([["m:1", 1], ["m:2", 0]]);
    expect(outbox.status()).toMatchObject({ uploads: { waiting: 0, lastError: null } });
    expect(outbox.status().lastError).toMatch(/could not reach Nexus/);
  });

  it("the Private Bot's writes keep going through its signed client on both lanes", async () => {
    const outbox = new NexusOutbox(tempDir(), () => 1_800_000_000_000);
    const calls: string[] = [];
    const named = (who: string): NexusToolClient => ({
      async call(tool) { calls.push(`${who}:${tool}`); return { success: true }; },
      close: async () => undefined,
    });
    outbox.enqueue({ key: "m:work", tool: "memory_write", args: { title: "work" } });
    outbox.enqueue({ key: "m:private", tool: "memory_write", args: { title: "private" }, private: true });
    outbox.enqueue({ key: "file:work", tool: "files_write", args: { filename: "work.png" }, bytes: Buffer.alloc(16, 7) });
    outbox.enqueue({ key: "file:private", tool: "files_write", args: { filename: "private.png" }, bytes: Buffer.alloc(16, 7), private: true });
    expect(await outbox.drain(named("plain"), named("signed"))).toBe(4);
    expect([...calls].sort()).toEqual(["plain:files_write", "plain:memory_write", "signed:files_write", "signed:memory_write"]);
  });
});

describe("what the person is shown while a file is stuck", () => {
  const BOT = { id: "bot-sample", name: "Sample Bot" };

  it("Nexus stays connected, memory keeps saving and reading, and the file is reported as waiting to upload", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const { spec, starts } = fakeBridge({ SILENT_TOOLS: "files_write" });
    const dir = tempDir();
    const logs: string[] = [];
    const memory = new NexusMemory({
      dataDir: dir,
      config: () => ({ mcpServers: { nexus: { type: "http", url: "https://nexus.example.test/mcp" } } }) as unknown as AppConfig,
      serverSpec: () => spec,
      mdm: () => ({ nexusMemoryAlways: false, hipaaManaged: false }),
      env: {}, platform: "darwin", log: (line) => logs.push(line),
      retry: { random: () => 0, sleep: async () => undefined },
    });
    closers.push(() => memory.stop());
    expect(memory.settings().connected).toBe(true);

    const shot = join(dir, "shot.png");
    writeFileSync(shot, Buffer.alloc(64 * 1024, 7));
    expect(memory.queueFile({ bot: BOT, threadId: "t-1", path: shot, origin: "person" })).toBe("queued");
    memory.outbox.enqueue({ key: "m:1", tool: "memory_write", args: { layer: "journal", title: "a note", content: "saved while a file uploads" } });

    // "Send now": the note is sent and the call returns while the file is still uploading.
    expect(await memory.sendNow()).toBe(1);
    await until("both bridges to be running", () => starts() === 2);
    // Started is not connected. An upload that runs out of time while its bridge is still
    // connecting is a slow start, which begins no wait; this test is about one Nexus never answers.
    await until("the file-transfer bridge to connect", () => logs.some((line) => line.startsWith("file transfers: bridge started")));
    let status = memory.status();
    expect(status).toMatchObject({ connected: true, pending: 1, lastError: null, uploads: { waiting: 1, lastError: null } });
    expect(status.link).toMatchObject({ state: "connected", transfers: { state: "ok" } });
    const search = await memory.getClient()!.call("memory_search", { query: "q" });

    // The upload runs out of its time (20 s for a file this small).
    await vi.advanceTimersByTimeAsync(21_000);
    await until("the failed upload to be recorded", () => memory.outbox.pending()[0]?.attempts === 1);

    status = memory.status();
    expect(status).toMatchObject({ connected: true, pending: 1, lastError: null, uploads: { waiting: 1 } });
    expect(status.uploads.lastError).toMatch(/did not answer in time/);
    expect(status.link).toMatchObject({ state: "connected", cause: null, retryInMs: 0, transfers: { state: "waiting" } });
    // Memory search still answers from the same bridge; a note written now is sent at once.
    expect(await memory.getClient()!.call("memory_search", { query: "q" })).toMatchObject({ pid: search.pid });
    memory.outbox.enqueue({ key: "m:2", tool: "memory_write", args: { layer: "journal", title: "another note", content: "after the upload failed" } });
    expect(await memory.sendNow()).toBe(1);
    expect(memory.status()).toMatchObject({ pending: 1, lastError: null, uploads: { waiting: 1 } });
    expect(starts()).toBe(2);
    expect(logs.join("\n")).toMatch(/file transfers: files_write \(0\.1 MB\) did not finish in 20\.7 s/);
  }, 30_000);
});
