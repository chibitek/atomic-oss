// The accounts stdio proxy holds nothing: it forwards tools/list and
// tools/call to the harness with its turn capability and relays the answer.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, describe, expect, it } from "vitest";

import { SERVER_ROOT, SPAWNED_PROXIES } from "./proxy-paths.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

describe("accounts proxy", () => {
  it("is a spawned proxy the server bundle builds", () => {
    expect(existsSync(SPAWNED_PROXIES.accounts)).toBe(true);
    const script = readFileSync(join(SERVER_ROOT, "../scripts/bundle-server.mjs"), "utf8");
    expect(script.match(/const ENTRY_POINTS = \[([\s\S]*?)\];/)?.[1]).toMatch(/["']accounts-proxy\.ts["']/);
  });

  it("forwards list and call with its bearer and relays errors as tool errors", async () => {
    const seen: Array<{ method: string; path: string; auth: string | undefined; body: string }> = [];
    const harness = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => { body += chunk; });
      req.on("end", () => {
        seen.push({ method: req.method ?? "", path: req.url ?? "", auth: req.headers.authorization, body });
        res.setHeader("content-type", "application/json");
        if (req.url === "/api/internal/accounts/tools") return res.end(JSON.stringify({ tools: [{ name: "gmail_search", inputSchema: { type: "object" } }] }));
        const call = JSON.parse(body) as { name: string };
        if (call.name === "gmail_search") return res.end(JSON.stringify({ text: "found 1", isError: false }));
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: "This bot may not use home@example.com." }));
      });
    });
    servers.push(harness);
    await new Promise<void>((ready) => harness.listen(0, "127.0.0.1", ready));
    const port = (harness.address() as AddressInfo).port;

    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", SPAWNED_PROXIES.accounts], {
      env: { PATH: process.env.PATH, OMB_HARNESS_URL: `http://127.0.0.1:${port}`, OMB_ACCOUNTS_TOKEN: "turn-token" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout });
    const replies = new Map<number, (value: Record<string, unknown>) => void>();
    lines.on("line", (line) => {
      const message = JSON.parse(line) as { id: number };
      replies.get(message.id)?.(message as unknown as Record<string, unknown>);
    });
    let next = 0;
    const request = (method: string, params: unknown = {}) => new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next;
      replies.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    try {
      expect((await request("initialize", { protocolVersion: "2025-06-18" })).result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "atomic-accounts" } });
      expect((await request("tools/list")).result).toEqual({ tools: [{ name: "gmail_search", inputSchema: { type: "object" } }] });
      expect((await request("tools/call", { name: "gmail_search", arguments: { q: "x" } })).result).toEqual({ content: [{ type: "text", text: "found 1" }] });
      expect((await request("tools/call", { name: "gmail_search_other", arguments: { account: "home@example.com" } })).result)
        .toEqual({ content: [{ type: "text", text: "This bot may not use home@example.com." }], isError: true });
    } finally {
      child.kill();
    }
    expect(seen.map((entry) => entry.auth)).toEqual(Array(3).fill("Bearer turn-token"));
    expect(JSON.parse(seen[1]!.body)).toEqual({ name: "gmail_search", arguments: { q: "x" } });
  });

  // Regression: a pooled engine keeps this proxy process across turns, so the
  // bearer must be re-read from the token file on every call — a token carried
  // only in the spawn environment is revoked by turn two and every accounts
  // call answers "this turn's tool access has expired".
  it("reads its bearer from the token file per call, so a new turn's token is picked up", async () => {
    const auths: Array<string | undefined> = [];
    const harness = createServer((req, res) => {
      req.resume();
      req.on("end", () => {
        auths.push(req.headers.authorization);
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ tools: [] }));
      });
    });
    servers.push(harness);
    await new Promise<void>((ready) => harness.listen(0, "127.0.0.1", ready));
    const port = (harness.address() as AddressInfo).port;

    const tokenFile = join(mkdtempSync(join(tmpdir(), "accounts-token-")), "turn.token");
    writeFileSync(tokenFile, "turn-one\n");
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", SPAWNED_PROXIES.accounts], {
      env: {
        PATH: process.env.PATH,
        OMB_HARNESS_URL: `http://127.0.0.1:${port}`,
        OMB_ACCOUNTS_TOKEN: "spawn-token",
        OMB_ACCOUNTS_TOKEN_FILE: tokenFile,
      },
      stdio: ["pipe", "pipe", "inherit"],
    });
    const lines = createInterface({ input: child.stdout });
    const replies = new Map<number, (value: Record<string, unknown>) => void>();
    lines.on("line", (line) => {
      const message = JSON.parse(line) as { id: number };
      replies.get(message.id)?.(message as unknown as Record<string, unknown>);
    });
    let next = 0;
    const request = (method: string, params: unknown = {}) => new Promise<Record<string, unknown>>((resolve) => {
      const id = ++next;
      replies.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    try {
      await request("tools/list");
      writeFileSync(tokenFile, "turn-two\n"); // the harness rewriting it at the next turn
      await request("tools/list");
      rmSync(tokenFile); // unreadable file falls back to the spawn token
      await request("tools/list");
    } finally {
      child.kill();
    }
    expect(auths).toEqual(["Bearer turn-one", "Bearer turn-two", "Bearer spawn-token"]);
  });
});
