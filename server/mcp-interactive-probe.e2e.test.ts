// Run with pnpm exec vitest run server/mcp-interactive-probe.e2e.test.ts.
// Atomic Engineering, 2026-10-30: isolated Test/Reconnect callback lifetime.
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { createServer } from "node:net";

it("Test without connect=1 and Reconnect share a listener beyond eight seconds", async () => {
  const home = mkdtempSync(join(tmpdir(), "atomic-mcp-interactive-"));
  let child: ChildProcess | undefined;
  const reservation = createServer();
  await new Promise<void>((resolve) => reservation.listen(0, "127.0.0.1", resolve));
  const address = reservation.address();
  if (!address || typeof address === "string") throw new Error("missing port");
  const port = address.port;
  await new Promise<void>((resolve) => reservation.close(() => resolve()));
  try {
    const data = join(home, ".atomic-app");
    const bridge = join(home, "mcp-remote", "proxy.js");
    const starts = join(home, "starts");
    mkdirSync(data);
    mkdirSync(join(home, "mcp-remote"));
    // No browser, OAuth endpoint or credentials: a delayed real stdio handshake.
    writeFileSync(bridge, `
const fs = require('node:fs');
const readline = require('node:readline');
fs.appendFileSync(${JSON.stringify(starts)}, 'started\\n');
readline.createInterface({input:process.stdin}).on('line', line => {
  const frame=JSON.parse(line);
  const send = result => process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:frame.id,result})+'\\n');
  if(frame.method==='initialize') setTimeout(()=>send({protocolVersion:'2025-06-18',capabilities:{},serverInfo:{name:'fixture',version:'1'}}),9000);
  if(frame.method==='tools/list') send({tools:[]});
});
`);
    writeFileSync(join(data, "config.json"), JSON.stringify({
      mcpServers: { example: { command: process.execPath, args: [bridge, "https://example.test/mcp"], env: {}, enabled: false } },
    }));
    let logs = "";
    child = spawn(process.execPath, [fileURLToPath(new URL("./index.ts", import.meta.url))], {
      env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home, OMB_PORT: String(port), OMB_MODEL_LEVELS_REFRESH: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stderr!.on("data", (chunk: Buffer) => { logs = (logs + chunk.toString()).slice(-4000); });
    child.stdout!.resume();
    const base = `http://127.0.0.1:${port}`;
    const deadline = Date.now() + 30_000;
    for (;;) {
      try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* starting */ }
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`Fixture did not start: ${logs}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const responses = await Promise.all(["test", "reconnect", "test", "test", "reconnect"].map(async (action) => {
      const response = await fetch(`${base}/api/mcp/servers/example/${action}`, { method: "POST", signal: AbortSignal.timeout(20_000) });
      expect(response.status).toBe(200);
      return await response.json() as { ok: boolean };
    }));
    expect(responses.every((response) => response.ok)).toBe(true);
    expect(readFileSync(starts, "utf8")).toBe("started\n");
  } finally {
    if (child && child.exitCode === null) {
      const stopped = new Promise<void>((resolve) => child!.once("close", () => resolve()));
      child.kill("SIGTERM");
      const force = setTimeout(() => child!.kill("SIGKILL"), 5000);
      await stopped;
      clearTimeout(force);
    }
    rmSync(home, { recursive: true, force: true });
  }
}, 45_000);
