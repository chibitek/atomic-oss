import { createHash } from "node:crypto";
import { createServer as createPortHolder } from "node:net";
// The built bridge (resources/mcp-remote/proxy.js) against a scripted OAuth
// server: a background start that reaches the browser step must exit 77 with
// its marker instead of opening a tab.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { StdioMcpSpec } from "./contracts.ts";
import { bridgeMcpRemote, exitMeansSignInRequired, MCP_SIGN_IN_REQUIRED_EXIT } from "./mcp-remote-bridge.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const BRIDGE = join(dirname(fileURLToPath(import.meta.url)), "..", "resources", "mcp-remote", "proxy.js");

function oauthServer(): Promise<{ server: Server; base: string }> {
  const server = createServer(async (req, res) => {
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    let body = "";
    for await (const chunk of req) body += chunk;
    const send = (code: number, value: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(code, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(value));
    };
    const path = new URL(req.url ?? "/", base).pathname;
    if (path === "/mcp") return send(401, { error: "unauthorized" }, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"` });
    if (path.startsWith("/.well-known/oauth-protected-resource")) return send(200, { resource: `${base}/mcp`, authorization_servers: [base] });
    if (path.startsWith("/.well-known/")) {
      return send(200, {
        issuer: base,
        authorization_endpoint: `${base}/authorize`,
        token_endpoint: `${base}/token`,
        registration_endpoint: `${base}/register`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["none"],
      });
    }
    if (path === "/token") return send(400, { error: "invalid_grant" });
    if (path === "/register") return send(201, { ...(JSON.parse(body || "{}") as object), client_id: "fake-client" });
    res.writeHead(200);
    res.end("ok");
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
    resolve({ server, base: `http://127.0.0.1:${(server.address() as { port: number }).port}` });
  }));
}

describe.skipIf(!existsSync(BRIDGE))("bundled mcp-remote bridge", () => {
  let scratch: string;
  let server: Server | undefined;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-bridge-e2e-")); });
  afterEach(async () => {
    server?.close();
    server = undefined;
    await removeTempDir(scratch);
  });

  it("refuses an occupied default callback port instead of changing the registered redirect", async () => {
    const started = await oauthServer();
    server = started.server;
    const url = `${started.base}/mcp`;
    const hash = createHash("md5").update(url).digest("hex");
    const port = 3335 + parseInt(hash.slice(0, 4), 16) % 45816;
    const holder = createPortHolder();
    await new Promise<void>((resolve, reject) => {
      holder.once("error", reject);
      holder.listen(port, "127.0.0.1", resolve);
    });
    let child: ReturnType<typeof spawn> | undefined;
    try {
      const spec = bridgeMcpRemote(
        { command: "npx", args: ["-y", "mcp-remote", url, "--allow-http"], env: {} } as StdioMcpSpec,
        { bridge: BRIDGE, execPath: process.execPath, allowBrowser: true },
      );
      child = spawn(spec.command, spec.args, {
        env: { PATH: process.env.PATH, ...spec.env, HOME: scratch, MCP_REMOTE_CONFIG_DIR: join(scratch, ".mcp-auth") },
        stdio: ["pipe", "pipe", "pipe"],
      });
      child.stdout!.resume();
      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
      const code = await new Promise<number | null>((resolve, reject) => {
        const timer = setTimeout(() => { child!.kill(); reject(new Error("bridge did not reject occupied port")); }, 15_000);
        child!.once("exit", (value) => { clearTimeout(timer); resolve(value); });
      });
      expect(code).toBe(1);
      expect(stderr).toContain("EADDRINUSE");
    } finally {
      child?.kill();
      holder.close();
    }
  }, 20_000);

  it("does not claim connection success when the callback token exchange fails", async () => {
    const started = await oauthServer();
    server = started.server;
    // Intercept only the fixture's browser launcher. No browser or live account is used.
    const source = readFileSync(BRIDGE, "utf8");
    const declaration = /async function openBrowser\((\w+)\) \{/;
    expect(source.match(declaration)).not.toBeNull();
    const fixture = join(scratch, "bridge.mjs");
    for (const asset of ["chibitek-logo.png", "mochii.png"]) {
      writeFileSync(join(scratch, asset), readFileSync(join(dirname(BRIDGE), asset)));
    }
    writeFileSync(fixture, source.replace(declaration, (_match, arg) =>
      `async function openBrowser(${arg}) { process.stderr.write("FIXTURE_AUTH_URL=" + ${arg} + "\\n"); return;`));
    const child = spawn(process.execPath, [fixture, `${started.base}/mcp`, "--allow-http", "--host", "127.0.0.1"], {
      env: { PATH: process.env.PATH, HOME: scratch, MCP_REMOTE_CONFIG_DIR: join(scratch, ".mcp-auth") },
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stdout.resume();
    const exited = new Promise<number | null>((resolve) => child.once("exit", resolve));
    try {
      const authorization = await new Promise<URL>((resolve, reject) => {
        let output = "";
        const timer = setTimeout(() => reject(new Error("No fixture authorization URL")), 10_000);
        child.stderr.on("data", (chunk: Buffer) => {
          output += chunk.toString();
          const match = /FIXTURE_AUTH_URL=(.+)\n/.exec(output);
          if (match) { clearTimeout(timer); resolve(new URL(match[1])); }
        });
      });
      const callback = new URL(authorization.searchParams.get("redirect_uri")!);
      callback.searchParams.set("code", "fixture-denied-code");
      callback.searchParams.set("state", authorization.searchParams.get("state")!);
      const response = await fetch(callback);
      const html = await response.text();
      expect(html).toContain("Sign-in received");
      expect(html).not.toContain("You’re connected");
      expect(html).not.toContain("Secure connection complete");
      expect(await exited).toBe(1);
      const files = readdirSync(join(scratch, ".mcp-auth"), { recursive: true });
      expect(files.filter((file) => String(file).endsWith("tokens.json"))).toEqual([]);
    } finally { child.kill(); await exited; }
  }, 20_000);

  it("exits 77 without creating an OAuth verifier or opening a browser on a background start", async () => {
    const started = await oauthServer();
    server = started.server;
    const spec = bridgeMcpRemote(
      { command: "npx", args: ["-y", "mcp-remote", `${started.base}/mcp`, "--allow-http"], env: {} } as StdioMcpSpec,
      { bridge: BRIDGE, execPath: process.execPath, allowBrowser: false },
    );
    // A browser command that would leave proof if anything tried to open one.
    const opened = join(scratch, "opened");
    const child = spawn(spec.command, spec.args, {
      env: { ...process.env, ...spec.env, HOME: scratch, MCP_REMOTE_CONFIG_DIR: join(scratch, ".mcp-auth"), BROWSER: `touch ${opened}` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } } })}\n`);
    const code = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error(`bridge did not exit: ${stderr.slice(-500)}`)); }, 30_000);
      child.once("exit", (exitCode) => { clearTimeout(timer); resolve(exitCode); });
    });
    expect(code).toBe(MCP_SIGN_IN_REQUIRED_EXIT);
    expect(exitMeansSignInRequired(code, stderr)).toBe(true);
    expect(stderr).toContain("ATOMIC_MCP_SIGN_IN_REQUIRED");
    expect(existsSync(opened)).toBe(false);
    const authDir = join(scratch, ".mcp-auth");
    const files = existsSync(authDir) ? readdirSync(authDir, { recursive: true }) : [];
    expect(files.filter((file) => String(file).includes("code_verifier"))).toEqual([]);
    expect(files.filter((file) => String(file).endsWith("tokens.json"))).toEqual([]);
  }, 40_000);
});
