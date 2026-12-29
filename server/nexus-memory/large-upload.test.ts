// A large file sent to Nexus. On Dec 23, 2026 an 8.7 MB image could still not
// be saved after Nexus began to accept it: the call had 20 seconds for an
// 11.6 MB request, timed out on every try, and the bridge was restarted under
// it. These tests run a real stdio child (and a real HTTP server) to pin three
// things: a call that carries a file gets time for the upload, a health check
// does not restart a bridge that is busy with a call, and Nexus's "Request
// too large" answer is final.
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NEXUS_CALL_CEILING_MS, NEXUS_CALL_FLOOR_MS, nexusCallTimeoutMs } from "./call-time.ts";
import { nexusClientFor, NexusRejectedError, NexusUnavailableError, parseToolResult, type NexusToolClient } from "./client.ts";
import { NEXUS_FILE_MAX_BYTES, NexusOutbox } from "./outbox.ts";

/** A stdio MCP server standing in for the mcp-remote bridge, dialled in through env vars:
 *  STARTS_FILE      one line appended per process start
 *  SILENT_TOOLS     tools (comma separated) that are never answered
 *  UPLOAD_DELAY_MS  how long files_write takes
 *  UPLOAD_ERROR     files_write is answered with this JSON-RPC error message
 *  PING_DELAY_MS    how long ping takes (a line busy with an upload) */
const BRIDGE = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(process.env.STARTS_FILE, "start\\n");
const ms = (name) => Number(process.env[name] ?? 0);
const silent = (process.env.SILENT_TOOLS ?? "").split(",");
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, ...body }) + "\\n");
  const ok = () => send({ result: { content: [{ type: "text", text: JSON.stringify({ success: true, pid: process.pid, tool: frame.params.name }) }] } });
  if (frame.method === "initialize") send({ result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "fake-bridge", version: "1" } } });
  else if (frame.method === "ping") setTimeout(() => send({ result: {} }), ms("PING_DELAY_MS"));
  else if (frame.method !== "tools/call" || silent.includes(frame.params.name)) return;
  else if (frame.params.name !== "files_write") ok();
  else if (process.env.UPLOAD_ERROR) send({ error: { code: -32001, message: process.env.UPLOAD_ERROR } });
  else setTimeout(ok, ms("UPLOAD_DELAY_MS"));
});
`;

const dirs: string[] = [];
const clients: NexusToolClient[] = [];
const servers: Server[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done()));
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "nexus-upload-"));
  dirs.push(dir);
  return dir;
}

function bridge(env: Record<string, string> = {}, options: Parameters<typeof nexusClientFor>[2] = {}, logs?: string[]) {
  const dir = tempDir();
  const script = join(dir, "bridge.mjs");
  writeFileSync(script, BRIDGE);
  const starts = join(dir, "starts.txt");
  writeFileSync(starts, "");
  const client = nexusClientFor(
    { command: process.execPath, args: [script], env: { STARTS_FILE: starts, ...env } },
    logs ? (line) => logs.push(line) : undefined,
    options,
  )!;
  clients.push(client);
  return { client, starts: () => readFileSync(starts, "utf8").trim().split("\n").filter(Boolean).length };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const base64Length = (bytes: number) => 4 * Math.ceil(bytes / 3);
/** The file that was stuck in the outbox on Dec 23, 2026, as it travels. */
const STUCK_FILE_BYTES = 8_726_449;
const STUCK_FILE_BASE64 = "A".repeat(base64Length(STUCK_FILE_BYTES));

/** Follows a call without awaiting it, so a test can ask whether it is still running. */
function follow(call: Promise<unknown>): { state: "running" | "answered" | "failed"; error?: unknown } {
  const seen: { state: "running" | "answered" | "failed"; error?: unknown } = { state: "running" };
  call.then(() => { seen.state = "answered"; }, (error: unknown) => { seen.state = "failed"; seen.error = error; });
  return seen;
}

describe("how long a Nexus call may take", () => {
  it("a call without a file keeps 20 seconds", () => {
    expect(NEXUS_CALL_FLOOR_MS).toBe(20_000);
    expect(nexusCallTimeoutMs({})).toBe(20_000);
    expect(nexusCallTimeoutMs({ query: "what did we decide", scope: "work", limit: 6 })).toBe(20_000);
    expect(nexusCallTimeoutMs({ title: "a note", content: "x".repeat(24_000) })).toBe(20_000);
  });

  it("the 8.7 MB file gets 20 seconds plus its upload at 1 Mbit/s", () => {
    // 8,726,449 bytes are 11,635,268 bytes of base64; at 125,000 bytes a second that is 93.083 s.
    expect(STUCK_FILE_BASE64).toHaveLength(11_635_268);
    expect(nexusCallTimeoutMs({ content_base64: STUCK_FILE_BASE64 })).toBe(20_000 + 93_083);
  });

  it("never passes 5 minutes, and the largest file Nexus takes still fits under that", () => {
    expect(NEXUS_CALL_CEILING_MS).toBe(300_000);
    const largest = nexusCallTimeoutMs({ content_base64: "A".repeat(base64Length(NEXUS_FILE_MAX_BYTES)) });
    expect(largest).toBe(20_000 + 279_621);
    expect(largest).toBeLessThan(NEXUS_CALL_CEILING_MS);
    expect(nexusCallTimeoutMs({ content_base64: "A".repeat(60_000_000) })).toBe(NEXUS_CALL_CEILING_MS);
  });

  it("the bridge client waits that long: 20 seconds for a small call, 113 seconds for the 8.7 MB file", async () => {
    const { client } = bridge({ SILENT_TOOLS: "memory_write,files_write" });
    await client.call("memory_list", {}, 5_000); // the handshake, in real time
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const small = follow(client.call("memory_write", { title: "a note", content: "short" }));
    const upload = follow(client.call("files_write", { filename: "shot.png", content_base64: STUCK_FILE_BASE64 }));

    await vi.advanceTimersByTimeAsync(19_999);
    expect(small.state).toBe("running");
    expect(upload.state).toBe("running");
    await vi.advanceTimersByTimeAsync(2);
    expect(small.state).toBe("failed");
    expect(small.error).toMatchObject({ kind: "timeout" });
    // 20 seconds is not enough for 11.6 MB: the upload is still allowed to run.
    expect(upload.state).toBe("running");

    await vi.advanceTimersByTimeAsync(113_083 - 20_001 - 1);
    expect(upload.state).toBe("running");
    await vi.advanceTimersByTimeAsync(2);
    expect(upload.state).toBe("failed");
    expect(upload.error).toBeInstanceOf(NexusUnavailableError);
    expect(upload.error).toMatchObject({ kind: "timeout" });
  });
});

describe("a health check while an upload is in flight", () => {
  // The bridge here never answers a ping in time, as on a line that an upload fills.
  const BUSY = { UPLOAD_DELAY_MS: "1500", PING_DELAY_MS: "60000" };
  const QUICK_CHECK = { healthCheckAfterMs: 50, healthCheckTimeoutMs: 100 };

  it("is not made for a call that arrives during the upload, and the bridge is kept", async () => {
    const { client, starts } = bridge(BUSY, QUICK_CHECK);
    const first = await client.call("memory_list", {}, 5_000);
    const upload = client.call("files_write", { content_base64: "QUJD" });
    await sleep(150); // quiet for longer than healthCheckAfterMs, the upload still running
    const read = await client.call("memory_list", {}, 5_000);
    expect(read.pid).toBe(first.pid);
    expect((await upload).pid).toBe(first.pid);
    expect(starts()).toBe(1);
  });

  it("that fails after the upload went out does not restart the bridge under it", async () => {
    const logs: string[] = [];
    const { client, starts } = bridge(BUSY, QUICK_CHECK, logs);
    const first = await client.call("memory_list", {}, 5_000);
    await sleep(150);
    // Two calls at once after a quiet spell: the first pings, the upload goes out behind the ping.
    const read = client.call("memory_list", {}, 5_000);
    const upload = client.call("files_write", { content_base64: "QUJD" });
    const [readDone, uploadDone] = await Promise.allSettled([read, upload]);

    expect(uploadDone).toMatchObject({ status: "fulfilled", value: { success: true, pid: first.pid } });
    expect(readDone).toMatchObject({ status: "fulfilled", value: { success: true, pid: first.pid } });
    expect(starts()).toBe(1);
    expect(logs.join("\n")).not.toMatch(/starting a fresh one/);
  });

  it("still restarts a quiet bridge that answers nothing", async () => {
    const logs: string[] = [];
    const { client, starts } = bridge({ PING_DELAY_MS: "60000" }, QUICK_CHECK, logs);
    const first = await client.call("memory_list", {}, 5_000);
    await sleep(150);
    const second = await client.call("memory_list", {}, 5_000);
    expect(second.pid).not.toBe(first.pid);
    expect(starts()).toBe(2);
    expect(logs.join("\n")).toMatch(/starting a fresh one/);
  });
});

describe("Nexus answers that the request is too large (HTTP 413)", () => {
  // chibitek/nexus src/http/mcp-body.ts sendMcpBodyTooLarge, with the default limits.
  const refusal = (limitBytes: number, maxFileBytes: number) =>
    `Request too large: this endpoint accepts a body of at most ${limitBytes} bytes. A file saved with files_write can be at most ${maxFileBytes} bytes.`;
  const body = (limitBytes = 35_952_536, maxFileBytes = 26_214_400) =>
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: refusal(limitBytes, maxFileBytes), data: { limit_bytes: limitBytes, max_file_bytes: maxFileBytes } }, id: null });

  it.each([
    ["as the bridge passes it on", `mcp-remote: Error POSTing to endpoint: ${body()}`],
    ["with the status in the bridge's words", `mcp-remote: Error POSTing to endpoint (HTTP 413): ${body()}`],
    ["as Nexus words it", refusal(35_952_536, 26_214_400)],
    // A limit whose digits read like "try again later" (429) is still a final answer.
    ["when Nexus is set to a 4,290,000 byte file limit", `mcp-remote: Error POSTing to endpoint: ${body(6_720_000, 4_290_000)}`],
  ])("the bridge client calls it a rejection, %s", async (_name, message) => {
    const { client } = bridge({ UPLOAD_ERROR: message });
    const error = await client.call("files_write", { content_base64: "QUJD" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NexusRejectedError);
    expect((error as Error).message).toContain("Request too large");
  });

  it("a file over Nexus's own file limit is a rejection too, whatever digits the limit has", () => {
    // chibitek/nexus src/files/service.ts, for a Nexus whose NEXUS_FILE_MAX_BYTES is lower than the body allows.
    const answer = { content: [{ type: "text", text: JSON.stringify({ success: false, error: "file is larger than 4290000 bytes" }) }] };
    expect(() => parseToolResult(answer)).toThrow(NexusRejectedError);
  });

  it("the HTTP client calls it a rejection", async () => {
    const server = createServer((req, res) => {
      let text = "";
      req.on("data", (chunk) => { text += chunk; });
      req.on("end", () => {
        const frame = text ? JSON.parse(text) : {};
        res.setHeader("content-type", "application/json");
        if (frame.method === "initialize") res.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "t", version: "1" } } }));
        else if (frame.method === "tools/call") { res.statusCode = 413; res.end(body()); }
        else { res.statusCode = 202; res.end(); }
      });
    });
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const client = nexusClientFor({ type: "http", url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`, headers: {} })!;
    clients.push(client);
    await expect(client.call("files_write", { content_base64: "QUJD" })).rejects.toBeInstanceOf(NexusRejectedError);
  });

  it("the outbox sets the file aside at once, does not try it again, and sends the write behind it", async () => {
    const { client } = bridge({ UPLOAD_ERROR: `mcp-remote: Error POSTing to endpoint: ${body()}` });
    const dir = tempDir();
    let t = 1_800_000_000_000;
    const outbox = new NexusOutbox(dir, () => t);
    outbox.enqueue({ key: "file:t:abc", tool: "files_write", args: { filename: "shot.png" }, bytes: Buffer.alloc(1024, 7) });
    outbox.enqueue({ key: "b", tool: "memory_write", args: { title: "behind" } });

    expect(await outbox.drain(client)).toBe(1);
    expect(outbox.pending()).toHaveLength(0);
    const [parked] = outbox.failed();
    expect(parked).toMatchObject({ key: "file:t:abc", attempts: 0 });
    expect(parked!.lastError).toContain("Request too large");
    expect(readdirSync(join(dir, "blobs"))).toHaveLength(0);
    // Nothing is left to retry, however long the outbox waits.
    t += 24 * 60 * 60_000;
    expect(await outbox.drain(client)).toBe(0);
    expect(outbox.nextDueAt()).toBeNull();
  });
});
