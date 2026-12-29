import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createInterface } from "node:readline";
import { describe, expect, it } from "vitest";
import { gatedLocalComputer } from "./local-computer.ts";

// Drives the real proxy process (the bridge every engine talks to) with a disposable driver,
// to prove the fast Mac tools are listed, answered here, gated, and that aliases reach the driver.
const DRIVER = `
const readline = require("node:readline");
readline.createInterface({input: process.stdin}).on("line", (line) => {
  const m = JSON.parse(line);
  const result = m.method === "tools/list"
    ? {tools:[{name:"launch_app",description:"Launch a macOS app in the background.",inputSchema:{type:"object",properties:{}}},{name:"invoke_menu",inputSchema:{type:"object",properties:{}}},{name:"bring_to_front",inputSchema:{type:"object",properties:{}}},{name:"click",description:"Click.",inputSchema:{type:"object",properties:{}}}]}
    : {driverGot:{name:m.params?.name,arguments:m.params?.arguments}};
  process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result}) + "\\n");
});
`;

async function withProxy(held: boolean, run: (rpc: (method: string, params?: unknown) => Promise<{ result: { tools: unknown[]; isError?: boolean; content: Array<{ text: string }>; driverGot: { name: string; arguments: unknown } } }>) => Promise<void>) {
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ held, helpOpen: false, ...(held ? { blockedReason: "Another thread is using this computer." } : {}) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const connection = gatedLocalComputer(
    { command: process.execPath, args: ["-e", DRIVER], env: {}, platform: "darwin", scope: "local-computer" },
    { url: "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/control", token: "fixture-token" },
  );
  const child = spawn(connection.command, connection.args, { env: { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("OMB_"))), ...connection.env }, stdio: ["pipe", "pipe", "pipe"] });
  try {
    const lines = createInterface({ input: child.stdout! })[Symbol.asyncIterator]();
    let id = 0;
    await run(async (method, params) => {
      child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\n");
      const { value } = await lines.next();
      return JSON.parse(value as string);
    });
  } finally {
    child.kill("SIGKILL");
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe.skipIf(process.platform !== "darwin")("local computer proxy: Atomic's fast Mac tools", () => {
  it("lists open_app first with the driver's tools kept, and marks launch_app as background-only", async () => {
    await withProxy(false, async (rpc) => {
      const tools = (await rpc("tools/list")).result.tools as Array<{ name: string; description?: string; inputSchema: { type: string } }>;
      const names = tools.map((t) => t.name);
      expect(names.slice(0, 3)).toEqual(["open_app", "focus_app", "wait_for_window"]);
      expect(names).toEqual(expect.arrayContaining(["launch_app", "click", "focus_window", "close_window", "open_url"]));
      expect(tools.find((t) => t.name === "launch_app")!.description).toContain("open_app");
      for (const tool of tools) expect(tool.inputSchema.type).toBe("object");
    });
  });

  it("answers our tools in the bridge (the driver never sees them) and validates before acting", async () => {
    await withProxy(false, async (rpc) => {
      const reply = (await rpc("tools/call", { name: "open_app", arguments: {} })).result;
      expect(reply.isError).toBe(true);
      expect(reply.content[0].text).toMatch(/give app or bundle_id/);
      expect(reply.driverGot).toBeUndefined();
      const url = (await rpc("tools/call", { name: "open_url", arguments: { url: "file:///etc/passwd" } })).result;
      expect(url.isError).toBe(true);
    });
  });

  it("rewrites an alias to the driver tool", async () => {
    await withProxy(false, async (rpc) => {
      expect((await rpc("tools/call", { name: "close_window", arguments: { pid: 4, window_id: 8 } })).result.driverGot).toEqual({ name: "invoke_menu", arguments: { pid: 4, window_id: 8, path: ["File", "Close Window"] } });
      expect((await rpc("tools/call", { name: "focus_window", arguments: { pid: 4 } })).result.driverGot).toEqual({ name: "bring_to_front", arguments: { pid: 4 } });
      expect((await rpc("tools/call", { name: "click", arguments: { pid: 4 } })).result.driverGot.name).toBe("click");
    });
  });

  it("refuses our tools too while the person holds the computer", async () => {
    await withProxy(true, async (rpc) => {
      const reply = (await rpc("tools/call", { name: "open_app", arguments: { app: "Calculator" } })).result;
      expect(reply.isError).toBe(true);
      expect(reply.content[0].text).toContain("Another thread is using this computer.");
    });
  });
});
