// The real bundled mcp-remote bridge, started exactly the way a turn starts
// a Chibitek server once the person signed in to Atomic with Chibitek
// (server/chibitek-mcp-credentials.ts): it reaches the server with the Stiki
// token as its bearer, never needs a browser, and the token never appears on
// argv or in the bridge's log. A local HTTP MCP server stands in for Nexus.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { STIKI_BEARER_ENV, withStikiCredential } from "./chibitek-mcp-credentials.ts";
import { CHIBITEK_NEXUS_URL } from "./company-mcp-tenancy.ts";
import { bridgeMcpRemote } from "./mcp-remote-bridge.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const BRIDGE = join(import.meta.dirname, "..", "resources", "mcp-remote", "proxy.js");
const TOKEN = "eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ1c2VyLTEifQ.c2lnbmF0dXJl";

let scratch = "";
let server: http.Server | null = null;
afterEach(async () => {
  server?.close();
  server = null;
  if (scratch) await removeTempDir(scratch);
});

async function fakeNexus(): Promise<{ url: string; authorizations: string[] }> {
  const authorizations: string[] = [];
  server = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    // Discovery probes (.well-known) are public; every MCP request must carry the token.
    if (req.url === "/mcp") authorizations.push(req.headers.authorization === `Bearer ${TOKEN}` ? "stiki" : req.headers.authorization ? "other" : "none");
    if (req.headers.authorization !== `Bearer ${TOKEN}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      return res.end('{"error":"unauthorized"}');
    }
    if (req.method !== "POST") {
      res.writeHead(405);
      return res.end();
    }
    const message = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } };
    if (message.id === undefined) {
      res.writeHead(202);
      return res.end();
    }
    const result = message.method === "initialize"
      ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "nexus-stand-in", version: "1" } }
      : { tools: [{ name: "memory_search", description: "Search memory", inputSchema: { type: "object" } }] };
    res.writeHead(200, { "Content-Type": "application/json", "Mcp-Session-Id": "session-1" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}/mcp`, authorizations };
}

describe("the bundled bridge with the Chibitek sign-in", () => {
  it("lists the server's tools with the Stiki token as bearer, no browser, and no token on argv or in its log", async () => {
    expect(existsSync(BRIDGE), "pnpm build:mcp-remote builds the bridge").toBe(true);
    scratch = mkdtempSync(join(tmpdir(), "omb-chibitek-bridge-"));
    const nexus = await fakeNexus();
    const started = bridgeMcpRemote(
      { command: "node", args: [BRIDGE, CHIBITEK_NEXUS_URL], env: { CHIBITEK_MCP_BRAND: "nexus" } as Record<string, string> },
      { bridge: BRIDGE, execPath: process.execPath, allowBrowser: false },
    );
    const signed = withStikiCredential(started, TOKEN);
    if (!("command" in signed)) throw new Error("expected a bridged start");
    // Same start, pointed at the stand-in (plain HTTP on loopback).
    const args = signed.args.map((arg) => (arg === CHIBITEK_NEXUS_URL ? nexus.url : arg));
    const child = spawn(process.execPath, [...args, "--allow-http"], {
      env: { PATH: process.env.PATH, HOME: scratch, ...signed.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    const send = (frame: object) => child.stdin.write(`${JSON.stringify(frame)}\n`);
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } });
    try {
      await waitFor(() => stdout.includes('"id":1'), 20_000);
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
      await waitFor(() => stdout.includes("memory_search"), 20_000);
    } finally {
      child.kill();
    }
    expect(signed.env[STIKI_BEARER_ENV]).toBe(TOKEN);
    expect(child.spawnargs.join(" ")).not.toContain(TOKEN);
    expect(stderr).not.toContain(TOKEN);
    expect(stderr).not.toContain("ATOMIC_MCP_SIGN_IN_REQUIRED");
    expect(nexus.authorizations.length).toBeGreaterThan(0);
    expect(nexus.authorizations.every((seen) => seen === "stiki")).toBe(true);
  }, 60_000);
});

async function waitFor(done: () => boolean, timeoutMs: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > until) throw new Error("timed out waiting for the bridge");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
