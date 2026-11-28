import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

import { CONTAINER, CUA_EXECUTABLE, CUA_SOCKET } from "./container-computer.ts";

const temporary: string[] = [];

afterEach(async () => {
  await Promise.all(temporary.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

// The fake Docker executable below is a POSIX shell script. The production
// bridge remains portable; only this byte-for-byte process fixture is gated.
const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("Local VM Cua MCP bridge", () => {
  it("passes MCP bytes unchanged to cua-driver mcp over the container runtime", async () => {
    const bin = await mkdtemp(join(tmpdir(), "openmausbot-container-mcp-"));
    temporary.push(bin);
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      "#!/bin/sh\nprintf 'ARGS:%s\\n' \"$*\" >&2\ncat\n",
      { mode: 0o700 },
    );
    await chmod(fakeDocker, 0o700);

    const input = '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n';
    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL("./container-mcp.ts", import.meta.url)), "docker", CONTAINER, CUA_SOCKET],
        {
          env: { ...process.env, OMB_EXTRA_PATH: bin, NODE_NO_WARNINGS: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(input);
    });

    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).toBe(input);
    expect(result.stderr).toContain(
      `ARGS:exec -i -u cua -e HOME=/home/cua -e DISPLAY=:1 -e CUA_DRIVER_INSTALL_CHANNEL=python_package ` +
        `-e CUA_DRIVER_RS_TELEMETRY_ENABLED=0 ${CONTAINER} ` +
        `${CUA_EXECUTABLE} mcp --socket ${CUA_SOCKET}`,
    );
  });

  it("answers ping locally so the bundled cua-driver is not invoked", async () => {
    const bin = await mkdtemp(join(tmpdir(), "openmausbot-container-mcp-ping-"));
    temporary.push(bin);
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      `#!/bin/sh\n` +
        `printf 'ARGS:%s\\n' "$*" >&2\n` +
        `while IFS= read -r line; do\n` +
        `  case "$line" in\n` +
        `    *'"method":"ping"'* ) printf 'PING-RECEIVED:%s\\n' "$line" >&2 ;;\n` +
        `    *'"method":"tools/list"'* ) printf '{"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\\n' ;;\n` +
        `  esac\n` +
        `done\n`,
      { mode: 0o700 },
    );
    await chmod(fakeDocker, 0o700);

    const input =
      '{"jsonrpc":"2.0","id":2,"method":"ping","params":{}}\n' +
      '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}\n';

    const result = await new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL("./container-mcp.ts", import.meta.url)), "docker", CONTAINER, CUA_SOCKET],
        {
          env: { ...process.env, OMB_EXTRA_PATH: bin, NODE_NO_WARNINGS: "1" },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout, stderr }));
      child.stdin.end(input);
    });

    expect(result.code, result.stderr).toBe(0);
    const lines = result.stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { jsonrpc: "2.0", id: 2, result: {} },
      { jsonrpc: "2.0", id: 1, result: { tools: [] } },
    ]);
    expect(result.stderr).not.toContain("PING-RECEIVED");
    expect(result.stderr).toContain(
      `ARGS:exec -i -u cua -e HOME=/home/cua -e DISPLAY=:1 -e CUA_DRIVER_INSTALL_CHANNEL=python_package ` +
        `-e CUA_DRIVER_RS_TELEMETRY_ENABLED=0 ${CONTAINER} ` +
        `${CUA_EXECUTABLE} mcp --socket ${CUA_SOCKET}`,
    );
  });

  it("remembers Cua Driver's tool list for a later deferred bridge", async () => {
    const bin = await mkdtemp(join(tmpdir(), "openmausbot-container-mcp-cache-"));
    temporary.push(bin);
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      `#!/bin/sh\n` +
        `while IFS= read -r line; do\n` +
        `  case "$line" in\n` +
        `    *'"method":"initialize"'* ) printf '{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}},"serverInfo":{"name":"cua-driver","version":"0.20.0"}}}\\n' ;;\n` +
        `    *'"method":"tools/list"'* ) printf '{"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"screenshot","inputSchema":{"type":"object"}}]}}\\n' ;;\n` +
        `  esac\n` +
        `done\n`,
      { mode: 0o700 },
    );
    await chmod(fakeDocker, 0o700);
    const cache = join(bin, "tools.json");
    const child = spawn(
      process.execPath,
      [fileURLToPath(new URL("./container-mcp.ts", import.meta.url)), "docker", CONTAINER, CUA_SOCKET],
      { env: { ...process.env, OMB_EXTRA_PATH: bin, NODE_NO_WARNINGS: "1", OMB_TOOL_CACHE: cache }, stdio: ["pipe", "pipe", "pipe"] },
    );
    const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
    child.stdin.end(
      '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n' +
        '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n',
    );
    expect(await closed).toBe(0);
    expect(JSON.parse(await readFile(cache, "utf8"))).toEqual({
      initialize: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cua-driver", version: "0.20.0" } },
      toolsList: { tools: [{ name: "screenshot", inputSchema: { type: "object" } }] },
    });
  });

  it("answers the handshake from the cache and holds the first tool call until the claim lands", async () => {
    // A Local VM that must be created first: the container does not exist
    // until the turn's claim, fired by the first screen call, brings it up.
    const bin = await mkdtemp(join(tmpdir(), "openmausbot-container-mcp-deferred-"));
    temporary.push(bin);
    const started = join(bin, "started");
    const fakeDocker = join(bin, "docker");
    await writeFile(
      fakeDocker,
      `#!/bin/sh\n` +
        `: > ${JSON.stringify(started)}\n` +
        `while IFS= read -r line; do\n` +
        `  printf 'RECEIVED:%s\\n' "$line" >&2\n` +
        `  case "$line" in\n` +
        `    *'"method":"initialize"'* ) printf '{"jsonrpc":"2.0","id":"omb-deferred-initialize","result":{"protocolVersion":"2025-06-18","capabilities":{"tools":{}}}}\\n' ;;\n` +
        `    *'"method":"tools/call"'* ) printf '{"jsonrpc":"2.0","id":3,"result":{"content":[{"type":"text","text":"captured"}]}}\\n' ;;\n` +
        `  esac\n` +
        `done\n`,
      { mode: 0o700 },
    );
    await chmod(fakeDocker, 0o700);
    const cache = join(bin, "tools.json");
    await writeFile(cache, JSON.stringify({
      initialize: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cua-driver", version: "0.20.0" } },
      toolsList: { tools: [{ name: "screenshot", inputSchema: { type: "object" } }] },
    }));
    // The harness's gate: the claim is queued behind another turn for the
    // first polls, then lands.
    let polls = 0;
    const control = createServer((_req, res) => {
      polls += 1;
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify(polls <= 2
        ? { held: true, helpOpen: false, pending: true, blockedReason: "Another thread is using this computer." }
        : { held: false, helpOpen: false }));
    });
    await new Promise<void>((resolve) => control.listen(0, "127.0.0.1", resolve));
    const port = (control.address() as { port: number }).port;
    try {
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL("./container-mcp.ts", import.meta.url)), "docker", CONTAINER, CUA_SOCKET],
        {
          env: {
            ...process.env, OMB_EXTRA_PATH: bin, NODE_NO_WARNINGS: "1",
            OMB_CONTROL_URL: `http://127.0.0.1:${port}/api/internal/computer-control?botId=b`, OMB_CONTROL_TOKEN: "t",
            OMB_TOOL_CACHE: cache, OMB_DEFER_CONNECT: "1",
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const closed = new Promise<number | null>((resolve) => child.on("close", resolve));
      const lines = () => stdout.trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));
      const until = async (accept: () => boolean) => {
        const end = Date.now() + 15_000;
        while (!accept()) {
          if (Date.now() > end) throw new Error(`timed out\n${stdout}\n${stderr}`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      };

      child.stdin.write(
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"claude","version":"1"}}}\n' +
          '{"jsonrpc":"2.0","method":"notifications/initialized"}\n' +
          '{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}\n',
      );
      await until(() => lines().length === 2);
      expect(lines()).toEqual([
        { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "cua-driver", version: "0.20.0" } } },
        { jsonrpc: "2.0", id: 2, result: { tools: [{ name: "screenshot", inputSchema: { type: "object" } }] } },
      ]);
      // The whole handshake happened without the container.
      expect(existsSync(started)).toBe(false);

      child.stdin.end('{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"screenshot","arguments":{}}}\n');
      expect(await closed, stderr).toBe(0);
      // The call waited through the pending polls instead of being refused,
      // then connected, replayed the agent's handshake, and went through.
      expect(polls).toBe(3);
      expect(lines()[2]).toEqual({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "captured" }] } });
      const received = stderr.split("\n").filter((line) => line.startsWith("RECEIVED:")).map((line) => JSON.parse(line.slice(9)));
      expect(received.map((frame) => frame.method)).toEqual(["initialize", "notifications/initialized", "tools/call"]);
      expect(received[0]).toMatchObject({ id: "omb-deferred-initialize", params: { clientInfo: { name: "claude" } } });
    } finally {
      await new Promise<void>((resolve) => control.close(() => resolve()));
    }
  });
});
