import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { verificationServerEnvironment } from "../scripts/control-omb.ts";
import { freePortBlock } from "./testing/ports.ts";
import { removeTempDir, waitForExit } from "./testing/cleanup.ts";

it("requests, saves and resumes a generic connection without persisting its secret in chat or config", async () => {
  const home = mkdtempSync(join(tmpdir(), "atomic-connection-secret-"));
  mkdirSync(join(home, "tmp"));
  const port = await freePortBlock([0, 1]);
  const owner = "D".repeat(43);
  const capabilityKey = "connection-secret-test";
  const secret = "fixture-only-credential-549812";
  writeFileSync(join(home, "config.json"), JSON.stringify({ instances: { claude: { driver: "claudeAgent", config: { cli: resolve("server/testing/fake-claude-cli.ts") } } } }));
  // Stand-in for Electron's private secure-store channel; never handles a real key.
  const prelude = `data:text/javascript,${encodeURIComponent(`
    import { EventEmitter } from 'node:events';
    import { existsSync } from 'node:fs';
    const bus = new EventEmitter();
    Object.defineProperty(process, 'parentPort', { value: {
      on(event, fn) { bus.on(event, fn); queueMicrotask(() => fn({ data: { type: 'openmausbot:desktop-mutation-token', token: '${owner}' } })); },
      postMessage(message) {
        if (message.type === 'openmausbot:mcp-secrets-save') queueMicrotask(() => bus.emit('message', { data: { type: 'openmausbot:mcp-secrets-save-result', requestId: message.requestId, ok: !existsSync(${JSON.stringify(join(home, "refuse-save"))}) } }));
      }
    }});
  `)}`;
  const child = spawn(process.execPath, ["--import", prelude, resolve("server/index.ts")], {
    env: { ...verificationServerEnvironment({}, home, port), OMB_DESKTOP_PARENT: "1", OMB_MCP_SECRET_STORE: "os", OMB_TEST_INTERNAL_CAPABILITY_KEY: capabilityKey },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let logs = "";
  child.stdout.on("data", chunk => { logs += chunk; });
  child.stderr.on("data", chunk => { logs += chunk; });
  const api = async (path: string, body?: unknown, bearer?: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", "x-chibi-desktop-owner": owner, ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  try {
    await expect.poll(async () => { try { return (await api("/api/health")).status; } catch { return 0; } }, { timeout: 20000 }).toBe(200);
    const created = await api("/api/bots", { name: "Sample Bot" });
    expect(created.status).toBe(201);
    const bot = created.body.bot as { id: string; threadId: string };
    const tokenResponse = await fetch(`http://127.0.0.1:${port}/api/testing/internal-capability`, {
      method: "POST", headers: { "content-type": "application/json", "x-chibi-desktop-owner": owner, "x-openmausbot-test-capability": capabilityKey },
      body: JSON.stringify({ botId: bot.id, threadId: bot.threadId, kind: "agents" }),
    });
    expect(tokenResponse.status).toBe(201);
    const { token } = await tokenResponse.json() as { token: string };
    const connection = { name: "sample", url: "https://example.com/mcp", header: "x-api-key" };
    const requested = await api("/api/internal/request-credential", { credentialId: "connectionSecret", connection }, token);
    expect(requested.status).toBe(201);
    const messageId = requested.body.messageId as string;
    expect((await api("/api/internal/request-credential", { credentialId: "connectionSecret", connection }, token)).body.messageId).toBe(messageId);
    const route = `/api/bots/${bot.id}/secret-cards/${messageId}`;
    expect((await api(`${route}/provided`, { threadId: bot.threadId })).status).toBe(409);
    expect((await api(`${route}/save`, { threadId: bot.threadId, value: secret }, token)).status).toBe(403);
    writeFileSync(join(home, "refuse-save"), "refuse");
    const refused = await api(`${route}/save`, { threadId: bot.threadId, value: secret });
    expect(refused.status).toBe(503);
    expect(JSON.stringify(refused.body)).not.toContain(secret);
    expect(readFileSync(join(home, "config.json"), "utf8")).not.toContain("x-api-key");
    unlinkSync(join(home, "refuse-save"));
    const saved = await api(`${route}/save`, { threadId: bot.threadId, value: secret });
    expect(saved).toMatchObject({ status: 200, body: { provided: true } });
    const disk = readFileSync(join(home, "config.json"), "utf8");
    expect(disk).not.toContain(secret);
    expect(disk).toContain("x-api-key");
    const transcript = JSON.stringify((await api("/api/bots?messages=50")).body);
    expect(transcript).toContain('"saved":true');
    expect(transcript).toContain('"provided":true');
    expect(transcript).not.toContain(secret);
    expect(JSON.stringify((await api("/api/mcp/servers")).body)).not.toContain(secret);
    expect((await api(`${route}/save`, { threadId: bot.threadId, value: "replacement-fixture" })).status).toBe(409);
    expect(logs).not.toContain(secret);
  } finally {
    child.kill("SIGTERM");
    await waitForExit(child, 5000);
    await removeTempDir(home);
  }
}, 40000);
