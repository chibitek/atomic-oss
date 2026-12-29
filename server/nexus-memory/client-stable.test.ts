// Atomic reported "Nexus not available" while Nexus was healthy (Dec 10, 2026).
// Cause: the per-turn read-back passed its 2.5 second budget down to the
// bridge's initialize handshake, so a cold mcp-remote bridge was killed
// mid-handshake (the server saw a 499), twice in a row, and the breaker then
// waited up to 30 minutes. These tests run a real stdio child and a real HTTP
// server to pin the fix: one shared bridge, never killed mid-handshake, and
// errors that say which part failed.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyNexusMessage,
  describeNexusFailure,
  nexusClientFor,
  NexusAuthError,
  NexusConnectingError,
  NexusInitializeError,
  NexusUnavailableError,
  retireNexusClient,
  type NexusToolClient,
} from "./client.ts";

/** A stdio MCP server whose behavior the test dials in through env vars:
 *  STARTS_FILE        one line appended per process start
 *  INIT_DELAY_MS      how long initialize takes (a cold mcp-remote bridge)
 *  INIT_DONE_FILE     written when initialize is answered (just before the reply)
 *  CALL_DELAY_MS      how long tools/call takes
 *  IGNORE_PING_FIRST  the first process started never answers ping (wedged) */
const SERVER = `
import { appendFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(process.env.STARTS_FILE, "start\\n");
const starts = readFileSync(process.env.STARTS_FILE, "utf8").trim().split("\\n").length;
const initDelay = Number(process.env.INIT_DELAY_MS ?? 0);
const callDelay = Number(process.env.CALL_DELAY_MS ?? 0);
const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  const reply = (result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\\n");
  if (frame.method === "initialize") {
    setTimeout(() => {
      // Marked before the reply: the parent may act on the reply (and close
      // this child) before a write placed after it has run.
      if (process.env.INIT_DONE_FILE) writeFileSync(process.env.INIT_DONE_FILE, "done");
      reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "stdio-nexus", version: "1" } });
    }, initDelay);
  } else if (frame.method === "ping") {
    if (process.env.IGNORE_PING_FIRST === "1" && starts === 1) return;
    reply({});
  } else if (frame.method === "tools/call") {
    setTimeout(() => reply({ content: [{ type: "text", text: JSON.stringify({ success: true, pid: process.pid, tool: frame.params.name }) }] }), callDelay);
  }
});
`;

let dir = "";
const clients: NexusToolClient[] = [];
const servers: Server[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close().catch(() => undefined);
  for (const server of servers.splice(0)) await new Promise<void>((done) => server.close(() => done()));
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function stdio(env: Record<string, string> = {}, options: Parameters<typeof nexusClientFor>[2] = {}, logs?: string[]) {
  dir = mkdtempSync(join(tmpdir(), "nexus-stable-"));
  const script = join(dir, "server.mjs");
  writeFileSync(script, SERVER);
  const starts = join(dir, "starts.txt");
  writeFileSync(starts, "");
  const client = nexusClientFor(
    { command: process.execPath, args: [script], env: { STARTS_FILE: starts, ...env } },
    logs ? (line) => logs.push(line) : undefined,
    options,
  )!;
  clients.push(client);
  return { client, starts: () => readFileSync(starts, "utf8").trim().split("\n").filter(Boolean).length, dir };
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

describe("one shared bridge, reused", () => {
  it("serves many sequential turns and a burst of parallel calls from one child", async () => {
    const { client, starts } = stdio();
    const pids = new Set<number>();
    for (let turn = 0; turn < 5; turn += 1) pids.add((await client.call("memory_list", {}, 5_000)).pid as number);
    const burst = await Promise.all([
      client.call("memory_list", {}, 5_000),
      client.call("files_list", {}, 5_000),
      client.call("memory_search", { query: "x" }, 5_000),
    ]);
    for (const result of burst) pids.add(result.pid as number);
    expect(starts()).toBe(1);
    expect(pids.size).toBe(1);
  });

  it("keeps the bridge across a quiet spell shorter than the idle time, and starts a fresh one only after it", async () => {
    const { client, starts } = stdio({}, { idleMs: 400 });
    await client.call("memory_list", {}, 5_000);
    await sleep(150);
    await client.call("memory_list", {}, 5_000);
    expect(starts()).toBe(1);
    await sleep(700);
    await client.call("memory_list", {}, 5_000);
    expect(starts()).toBe(2);
  });

  it("the default idle time is long enough that a turn every five minutes finds the bridge warm", async () => {
    const { NEXUS_BRIDGE_IDLE_MS } = await import("./client.ts");
    expect(NEXUS_BRIDGE_IDLE_MS).toBeGreaterThan(5 * 60_000);
  });

  it("does not stop the bridge under a call that is still running when an earlier call finishes", async () => {
    const { client, starts } = stdio({ CALL_DELAY_MS: "600" }, { idleMs: 200 });
    const slow = client.call("memory_search", {}, 5_000);
    await sleep(50);
    const quick = client.call("memory_list", {}, 5_000);
    const results = await Promise.all([slow, quick]);
    expect(results.every((r) => r.success === true)).toBe(true);
    expect(starts()).toBe(1);
  });

  it("pings a bridge that went quiet, and starts a fresh one when it is wedged, instead of failing the call", async () => {
    const logs: string[] = [];
    const { client, starts } = stdio({ IGNORE_PING_FIRST: "1" }, { healthCheckAfterMs: 50, healthCheckTimeoutMs: 200 }, logs);
    const first = await client.call("memory_list", {}, 5_000);
    await sleep(120);
    const second = await client.call("memory_list", {}, 5_000);
    expect(second.success).toBe(true);
    expect(second.pid).not.toBe(first.pid);
    expect(starts()).toBe(2);
    expect(logs.join("\n")).toMatch(/health check/);
  });

  it("a healthy bridge answers the ping and is reused", async () => {
    const { client, starts } = stdio({}, { healthCheckAfterMs: 50, healthCheckTimeoutMs: 500 });
    const first = await client.call("memory_list", {}, 5_000);
    await sleep(120);
    const second = await client.call("memory_list", {}, 5_000);
    expect(second.pid).toBe(first.pid);
    expect(starts()).toBe(1);
  });

  it("starts a fresh bridge on the next call when the child has died", async () => {
    const { client, starts } = stdio();
    const first = await client.call("memory_list", {}, 5_000);
    process.kill(first.pid as number, "SIGKILL");
    await sleep(150);
    const second = await client.call("memory_list", {}, 5_000);
    expect(second.success).toBe(true);
    expect(starts()).toBe(2);
  });
});

describe("a bridge is never killed mid-handshake", () => {
  it("a caller with a short budget stops waiting but leaves the handshake running for the next call", async () => {
    const { client, starts, dir } = stdio({ INIT_DELAY_MS: "1200", INIT_DONE_FILE: "" });
    void dir;
    // The per-turn read-back budget was 2.5 s; here 250 ms against a 1.2 s cold start.
    await expect(client.call("memory_list", {}, 250)).rejects.toBeInstanceOf(NexusConnectingError);
    await expect(client.call("files_list", {}, 250)).rejects.toBeInstanceOf(NexusConnectingError);
    // The next caller finds the same child, finished handshaking.
    const result = await client.call("memory_search", {}, 5_000);
    expect(result.success).toBe(true);
    expect(starts()).toBe(1);
  });

  it("the three read-back calls timing out together do not kill the child", async () => {
    const done = join(tmpdir(), `nexus-init-done-${process.pid}-${Date.now()}`);
    const { client, starts } = stdio({ INIT_DELAY_MS: "900", INIT_DONE_FILE: done });
    try {
      const settled = await Promise.allSettled([
        client.call("memory_search", {}, 200),
        client.call("memory_list", {}, 200),
        client.call("files_list", {}, 200),
      ]);
      expect(settled.every((r) => r.status === "rejected" && r.reason instanceof NexusConnectingError)).toBe(true);
      await sleep(1_300);
      // initialize was answered: the child was still alive to answer it.
      expect(existsSync(done)).toBe(true);
      expect((await client.call("memory_list", {}, 5_000)).success).toBe(true);
      expect(starts()).toBe(1);
    } finally {
      rmSync(done, { force: true });
    }
  });

  it("a caller giving up on a slow start is not an outage: it is not a NexusInitializeError", async () => {
    const { client } = stdio({ INIT_DELAY_MS: "800" });
    const error = await client.call("memory_list", {}, 100).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NexusConnectingError);
    expect(error).not.toBeInstanceOf(NexusInitializeError);
    await sleep(900);
  });

  it("retiring a client during its handshake waits for the handshake instead of killing it", async () => {
    const done = join(tmpdir(), `nexus-init-retire-${process.pid}-${Date.now()}`);
    const { client, starts } = stdio({ INIT_DELAY_MS: "700", INIT_DONE_FILE: done });
    try {
      await expect(client.call("memory_list", {}, 100)).rejects.toBeInstanceOf(NexusConnectingError);
      await retireNexusClient(client); // returns only once the handshake settled
      expect(existsSync(done)).toBe(true);
      expect(starts()).toBe(1);
    } finally {
      rmSync(done, { force: true });
    }
  });

  it("the handshake still has its own timeout, and then it is an initialize failure that says timeout", async () => {
    const { client } = stdio({ INIT_DELAY_MS: "5000" }, { handshakeMs: 300 });
    const error = await client.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(NexusInitializeError);
    expect((error as NexusInitializeError).kind).toBe("timeout");
    expect(describeNexusFailure(error)).toMatch(/did not answer in time \(timeout\)/);
  });
});

describe("which part failed", () => {
  it.each([
    ["Nexus answered HTTP 503", "server"],
    ["Nexus answered HTTP 502", "server"],
    ["Nexus answered HTTP 429", "server"],
    ["Nexus answered HTTP 401", "auth"],
    ["Nexus answered HTTP 403", "auth"],
    ["Unauthorized: provide a valid Bearer token", "auth"],
    ["Nexus did not answer initialize in time", "timeout"],
    ["The operation timed out", "timeout"],
    ["mcp-remote: fetch failed", "unreachable"],
    ["getaddrinfo ENOTFOUND api.example", "unreachable"],
    ["connect ECONNREFUSED 127.0.0.1:1", "unreachable"],
    ["Nexus bridge stopped", "bridge"],
    ["Could not start the Nexus bridge", "bridge"],
  ] as const)("%s is %s", (message, kind) => {
    expect(classifyNexusMessage(message)).toBe(kind);
    expect(new NexusUnavailableError(message).kind).toBe(kind);
  });

  it("an unknown message has no kind and is shown as it is", () => {
    expect(classifyNexusMessage("something odd")).toBeUndefined();
    expect(describeNexusFailure(new NexusUnavailableError("something odd"))).toBe("something odd");
  });

  it("says the part in plain words, and says it once", () => {
    const error = new NexusUnavailableError("Nexus answered HTTP 503");
    const text = describeNexusFailure(error);
    expect(text).toBe("Nexus answered with a server error (server): Nexus answered HTTP 503");
    expect(describeNexusFailure(Object.assign(error, { message: text }))).toBe(text);
    expect(describeNexusFailure(new NexusAuthError("Nexus answered HTTP 401"))).toMatch(/refused the Chibitek sign-in \(auth\)/);
    expect(describeNexusFailure(new NexusUnavailableError("mcp-remote: fetch failed"))).toMatch(/could not reach Nexus \(unreachable\)/);
  });

  it("a bridge that exits is a bridge failure, a refused sign-in is auth, and neither leaks a token", async () => {
    const exits = nexusClientFor({ command: process.execPath, args: ["-e", "process.exit(3)"], env: {} })!;
    clients.push(exits);
    const bridge = await exits.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(bridge).toBeInstanceOf(NexusInitializeError);
    expect((bridge as NexusInitializeError).kind).toBe("bridge");
    const refused = nexusClientFor({ command: process.execPath, args: ["-e", "process.exit(77)"], env: {} })!;
    clients.push(refused);
    const auth = await refused.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(auth).toBeInstanceOf(NexusAuthError);
    expect(describeNexusFailure(auth)).not.toMatch(/Bearer|eyJ/);
  });
});

describe("the HTTP client", () => {
  async function http(handler: Parameters<typeof createServer>[1]) {
    const server = createServer(handler);
    servers.push(server);
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const { port } = server.address() as AddressInfo;
    return `http://127.0.0.1:${port}/mcp`;
  }
  const spec = (url: string) => ({ type: "http" as const, url, headers: {} });

  it("tells a 503, a 401, a 403, a refused connection and a hang apart", async () => {
    const down = nexusClientFor(spec(await http((_req, res) => { res.statusCode = 503; res.end(); })))!;
    clients.push(down);
    const server = await down.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(server).toBeInstanceOf(NexusInitializeError);
    expect((server as NexusUnavailableError).kind).toBe("server");

    for (const status of [401, 403]) {
      const refused = nexusClientFor(spec(await http((_req, res) => { res.statusCode = status; res.end(); })))!;
      clients.push(refused);
      const auth = await refused.call("memory_list", {}, 5_000).catch((e: unknown) => e);
      expect(auth).toBeInstanceOf(NexusAuthError);
      expect(describeNexusFailure(auth)).toContain(`HTTP ${status}`);
    }

    const closed = await new Promise<string>((done) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const { port } = s.address() as AddressInfo; s.close(() => done(`http://127.0.0.1:${port}/mcp`)); }); });
    const unreachable = nexusClientFor(spec(closed))!;
    clients.push(unreachable);
    const gone = await unreachable.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(gone).toBeInstanceOf(NexusInitializeError);
    expect((gone as NexusUnavailableError).kind).toBe("unreachable");

    const hang = nexusClientFor(spec(await http(() => undefined)), undefined, { handshakeMs: 250 })!;
    clients.push(hang);
    const slow = await hang.call("memory_list", {}, 5_000).catch((e: unknown) => e);
    expect(slow).toBeInstanceOf(NexusInitializeError);
    expect((slow as NexusUnavailableError).kind).toBe("timeout");
  });

  it("one caller's short budget does not abort the handshake the others share", async () => {
    let initializes = 0;
    const url = await http((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        const frame = body ? JSON.parse(body) : {};
        res.setHeader("content-type", "application/json");
        if (frame.method === "initialize") {
          initializes += 1;
          setTimeout(() => res.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "t", version: "1" } } })), 700);
        } else if (frame.method === "tools/call") {
          res.end(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result: { content: [{ type: "text", text: JSON.stringify({ success: true }) }] } }));
        } else {
          res.statusCode = 202;
          res.end();
        }
      });
    });
    const client = nexusClientFor(spec(url))!;
    clients.push(client);
    await expect(client.call("memory_list", {}, 150)).rejects.toBeInstanceOf(NexusConnectingError);
    await expect(client.call("memory_list", {}, 5_000)).resolves.toMatchObject({ success: true });
    expect(initializes).toBe(1);
  });
});

