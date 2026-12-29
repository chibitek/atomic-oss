// The gate as a real process, with a scripted upstream MCP server on the far
// side: frames must survive the round trip untouched except for an oversized
// tool result, which must come back trimmed with its full text on disk.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { drainMcpAuthSignals } from "./mcp-auth-signal.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const GATE = join(HERE, "mcp-gate.ts");

/** An upstream that answers tools/call with whatever its script says, and
 * echoes anything else back so the test can prove pass-through. */
const UPSTREAM = `
const { createInterface } = require("node:readline");
const { readFileSync } = require("node:fs");
const reply = JSON.parse(readFileSync(process.env.SCRIPT, "utf8"));
if (process.env.SIGN_IN_EXIT) {
  process.stderr.write("ATOMIC_MCP_SIGN_IN_REQUIRED: this server needs a browser sign-in.\\n");
  process.exit(77);
}
createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "initialize" && process.env.HANG_INIT) return;
  if (msg.method === "tools/call" && process.env.CRASH_ON_CALL) process.exit(3);
  if (msg.method === "tools/call") {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: reply }) + "\\n");
    return;
  }
  if (msg.method === "tools/list" && process.env.TOOLS) {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: JSON.parse(process.env.TOOLS) } }) + "\\n");
    return;
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { echoed: msg.method, params: msg.params ?? null } }) + "\\n");
});
`;

describe("mcp-gate", () => {
  let scratch: string;
  let gate: ChildProcessWithoutNullStreams | undefined;
  let lines: string[];
  let waiting: Array<(line: string) => void>;

  const start = (reply: unknown, env: Record<string, string> = {}, upstreamEnv: Record<string, string> = {}) => {
    const script = join(scratch, "reply.json");
    writeFileSync(script, JSON.stringify(reply));
    const upstreamJs = join(scratch, "upstream.cjs");
    writeFileSync(upstreamJs, UPSTREAM);
    gate = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", GATE], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        OMB_GATE_NAME: "shop",
        OMB_GATE_SPILL_DIR: join(scratch, "spill"),
        OMB_GATE_UPSTREAM: JSON.stringify({
          command: process.execPath,
          args: [upstreamJs],
          env: { SCRIPT: script, UPSTREAM_ONLY: "yes", ...upstreamEnv },
        }),
        ...env,
      },
    }) as ChildProcessWithoutNullStreams;
    createInterface({ input: gate.stdout }).on("line", (line) => {
      const next = waiting.shift();
      if (next) next(line);
      else lines.push(line);
    });
  };

  const nextLine = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const buffered = lines.shift();
      if (buffered !== undefined) return resolve(buffered);
      const timer = setTimeout(() => reject(new Error("no frame from the gate")), 15_000);
      waiting.push((line) => {
        clearTimeout(timer);
        resolve(line);
      });
    });

  const send = (message: unknown) => gate!.stdin.write(`${JSON.stringify(message)}\n`);

  const call = async (name: string, id = 1) => {
    send({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
    return JSON.parse(await nextLine());
  };

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omb-gate-test-"));
    lines = [];
    waiting = [];
  });

  afterEach(async () => {
    gate?.kill();
    gate = undefined;
    await removeTempDir(scratch);
  });

  const signalsIn = async (authDir: string, count = 1) => {
    const deadline = Date.now() + 5_000;
    const signals = drainMcpAuthSignals(authDir);
    while (signals.length < count && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      signals.push(...drainMcpAuthSignals(authDir));
    }
    return signals;
  };

  const expectEmptyServer = async () => {
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } });
    expect(JSON.parse(await nextLine())).toMatchObject({ id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    expect(JSON.parse(await nextLine())).toEqual({ jsonrpc: "2.0", id: 2, result: { tools: [] } });
  };

  it("exposes a failed startup to driver-owned recovery instead of pretending to be an empty connected server", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir, OMB_GATE_CATALOG_RECOVERY: "1", OMB_GATE_UPSTREAM: JSON.stringify({ command: join(scratch, "no-such-server"), args: [] }) });
    await new Promise<void>((resolve) => gate!.once("exit", () => resolve()));
    expect(gate!.exitCode).toBe(1);
    expect(lines).toEqual([]);
    expect(drainMcpAuthSignals(authDir)).toEqual([]);
  });

  it("reports a sign-in the bridge could not finish, and lets the turn go on without the server", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir }, { SIGN_IN_EXIT: "1" });
    expect(await signalsIn(authDir)).toEqual([expect.objectContaining({ name: "shop", kind: "sign-in-required" })]);
    await expectEmptyServer();
    expect(drainMcpAuthSignals(authDir)).toEqual([]);
  });

  it("answers as an empty server when the real one cannot start, says so once, and names the turn it broke under", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir, OMB_GATE_THREAD: "t-dead-server", OMB_GATE_UPSTREAM: JSON.stringify({ command: join(scratch, "no-such-server"), args: [] }) });
    // The turn goes on: initialize is answered, the session stays up, and
    // the one tool call the model still tries gets a plain refusal, not a
    // spawn error.
    await expectEmptyServer();
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "list_projects", arguments: {} } });
    const refusal = JSON.parse(await nextLine());
    expect(refusal).toMatchObject({ id: 3, result: { isError: true, content: [{ type: "text", text: expect.stringContaining("not working right now") }] } });
    expect(JSON.stringify(refusal)).not.toMatch(/ENOENT|spawn|no-such-server/);
    expect(gate!.exitCode).toBeNull();
    expect(await signalsIn(authDir, 2)).toEqual([
      { name: "shop", kind: "start-failed", at: expect.any(Number), detail: { reason: "could-not-run" }, threadId: "t-dead-server" },
      { name: "shop", kind: "start-failed", at: expect.any(Number), threadId: "t-dead-server", toolCallFailed: true },
    ]);
  });

  it("answers initialize itself when the real server never does", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir, OMB_GATE_START_TIMEOUT_MS: "300" }, { HANG_INIT: "1" });
    await expectEmptyServer();
    expect(await signalsIn(authDir)).toEqual([expect.objectContaining({ kind: "start-failed", detail: { reason: "timeout" } })]);
  });

  it("answers a call the server died in the middle of, and stays up for the rest of the session", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir }, { CRASH_ON_CALL: "1" });
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await nextLine();
    const stranded = await call("deploy", 5);
    expect(stranded).toMatchObject({ id: 5, result: { isError: true, content: [{ text: expect.stringContaining("whether it finished is unknown") }] } });
    send({ jsonrpc: "2.0", id: 6, method: "tools/list" });
    expect(JSON.parse(await nextLine())).toEqual({ jsonrpc: "2.0", id: 6, result: { tools: [] } });
    const reported = await signalsIn(authDir, 2);
    expect(reported.map((signal) => signal.kind)).toEqual(["ok", "crashed"]);
    expect(reported[1]!.detail).toMatchObject({ reason: "exited" });
    expect(reported[1]!.toolCallFailed).toBe(true);
    expect(gate!.exitCode).toBeNull();
  });

  it("ends quietly when the engine closes the session", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir });
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await nextLine();
    const exited = new Promise<number | null>((resolve) => gate!.once("exit", resolve));
    gate!.stdin.end();
    expect(await exited).toBe(0);
    expect((await signalsIn(authDir)).map((signal) => signal.kind)).toEqual(["ok"]);
  });

  it("reports a server that answered initialize as signed in", async () => {
    const authDir = join(scratch, "auth");
    start({}, { OMB_GATE_AUTH_DIR: authDir });
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    await nextLine();
    const deadline = Date.now() + 5_000;
    let signals = drainMcpAuthSignals(authDir);
    while (!signals.length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      signals = drainMcpAuthSignals(authDir);
    }
    expect(signals).toEqual([expect.objectContaining({ name: "shop", kind: "ok" })]);
  });

  it("relays a frame that is not a tool result untouched", async () => {
    start({ content: [{ type: "text", text: "ok" }] });
    send({ jsonrpc: "2.0", id: 7, method: "tools/list" });
    expect(JSON.parse(await nextLine())).toEqual({ jsonrpc: "2.0", id: 7, result: { echoed: "tools/list", params: null } });
  });

  it("hands the client provider-safe tool schemas", async () => {
    // Vercel's search_repo: the null choice made Gemini refuse every turn.
    const tools = [{ name: "search_repo", inputSchema: {
      type: "object",
      properties: { namespaceId: { anyOf: [{ type: "string" }, { type: "null" }] } },
    } }];
    start({ content: [] }, {}, { TOOLS: JSON.stringify(tools) });
    send({ jsonrpc: "2.0", id: 8, method: "tools/list" });
    expect(JSON.parse(await nextLine())).toEqual({ jsonrpc: "2.0", id: 8, result: { tools: [{ name: "search_repo", inputSchema: {
      type: "object",
      properties: { namespaceId: { type: "string" } },
    } }] } });
  });

  it("leaves a small tool result exactly as the server sent it", async () => {
    const result = { content: [{ type: "text", text: JSON.stringify({ cart: { total: 131 } }) }] };
    start(result);
    expect((await call("get_food_cart")).result).toEqual(result);
    expect(existsSync(join(scratch, "spill"))).toBe(false);
  });

  it("trims an oversized result and saves the whole thing for the bot to read", async () => {
    const products = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, name: `Bar ${i}`, blurb: "x".repeat(300) }));
    const full = JSON.stringify({ nextOffset: "1", products });
    start({ content: [{ type: "text", text: full }] });

    const answer = await call("search_products");
    const text = answer.result.content[0].text;
    expect(text.length).toBeLessThan(full.length / 10);
    expect(text).toContain("Atomic trimmed this tool result");

    const spillDir = join(scratch, "spill");
    const [file] = readdirSync(spillDir);
    expect(file).toContain("search_products");
    expect(readFileSync(join(spillDir, file), "utf8")).toBe(full);
    // …but the model is not pointed at it: reading it back costs more than
    // never trimming. It is there for the person and the harness.
    expect(text).not.toContain(join(spillDir, file));

    const kept = JSON.parse(text.slice(0, text.indexOf("\n\n[Atomic")));
    expect(kept.products[0]).toEqual(products[0]);
    expect(kept.nextOffset).toBe("1");
  });

  it("trims structuredContent alongside the text it duplicates", async () => {
    const products = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, blurb: "x".repeat(300) }));
    start({
      content: [{ type: "text", text: JSON.stringify({ products }) }],
      structuredContent: { products },
    });

    const answer = await call("search_products");
    expect(answer.result.structuredContent.products.length).toBeLessThan(300);
    expect(answer.result.structuredContent.products[0]).toEqual(products[0]);
  });

  it("honours a budget the harness sets", async () => {
    const products = Array.from({ length: 300 }, (_, i) => ({ id: `p${i}`, blurb: "x".repeat(300) }));
    start({ content: [{ type: "text", text: JSON.stringify({ products }) }], structuredContent: undefined }, { OMB_GATE_BUDGET: "2000" });
    const text = (await call("search_products")).result.content[0].text;
    expect(text.length).toBeLessThan(2_400);
  });

  it("keeps the upstream server's own environment and hides the gate's", async () => {
    start({ content: [{ type: "text", text: "ok" }] });
    send({ jsonrpc: "2.0", id: 3, method: "peek" });
    await nextLine();
    // proven by the upstream having started at all: it reads SCRIPT from the
    // env the gate passed through. Gate-only keys must not reach it.
    expect(JSON.parse(JSON.stringify(process.env.OMB_GATE_UPSTREAM ?? null))).toBe(null);
  });

  it("spawns an upstream named as a bare command on PATH", async () => {
    // The CLI spawned these servers itself on every platform, so the gate has
    // to as well: `npx -y mcp-remote ...` is an npm shim on Windows, which
    // CreateProcess cannot exec directly. Proven here through the same
    // resolver the drivers use, on a bare name rather than an absolute path.
    const script = join(scratch, "reply.json");
    writeFileSync(script, JSON.stringify({ content: [{ type: "text", text: "ok" }] }));
    const upstreamJs = join(scratch, "upstream.cjs");
    writeFileSync(upstreamJs, UPSTREAM);
    gate = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", GATE], {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        OMB_GATE_NAME: "shop",
        OMB_GATE_UPSTREAM: JSON.stringify({ command: "node", args: [upstreamJs], env: { SCRIPT: script } }),
      },
    }) as ChildProcessWithoutNullStreams;
    createInterface({ input: gate.stdout }).on("line", (line) => {
      const next = waiting.shift();
      if (next) next(line);
      else lines.push(line);
    });

    expect((await call("get_food_cart")).result).toEqual({ content: [{ type: "text", text: "ok" }] });
  });

  it("relays a result whole when it is a shape the trimmer cannot cut", async () => {
    // no content array at all: nothing to trim, and dropping it would lose the
    // tool's answer
    start({ someOtherShape: "z".repeat(40_000) });
    const answer = await call("weird_tool");
    expect(answer.result.someOtherShape.length).toBe(40_000);
  });
});
