// A connector that fails its handshake the same way every time must not hold
// an attended turn for three attempts. The "higgsfield" connector answered
// every start with something that was not an MCP tools list: 161 failed
// attempts and 53 held turns in a week, about 30 s each. A failure the same
// start would repeat (not an MCP tools list, a missing command, a program that
// exits with an error) is tried once per turn; a slow start or a timeout keeps
// its three attempts.
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { McpAuthStateStore } from "./mcp-auth-state.ts";
import { McpHealthStore } from "./mcp-health.ts";
import { probeMcpServer, probeRetryable, type McpProbeResult } from "./mcp-probe.ts";
import { mcpTurnPolicy } from "./mcp-turn.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const fakeServer = fileURLToPath(new URL("./testing/fake-mcp-server.ts", import.meta.url));
const NOT_A_TOOLS_LIST = "The command did not return a valid MCP tools list.";

/** Answers the handshake, then tools/list with something that is not a tools
 * list, and records each start. */
const BAD_TOOLS_SERVER = `
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
appendFileSync(process.env.STARTS_FILE, "start\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const frame = JSON.parse(line);
  if (frame.id === undefined) return;
  const result = frame.method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "bad", version: "1" } } : { status: "ok" };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: frame.id, result }) + "\\n");
});
`;

let scratch: string;
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-deterministic-")); });
afterEach(async () => removeTempDir(scratch));

function badToolsSpec() {
  const script = join(scratch, "bad-tools.mjs");
  const starts = join(scratch, "starts.txt");
  writeFileSync(script, BAD_TOOLS_SERVER);
  writeFileSync(starts, "");
  return { spec: { command: process.execPath, args: [script], env: { STARTS_FILE: starts } }, starts: () => readFileSync(starts, "utf8").split("\n").filter(Boolean).length };
}

describe("what a failed discovery says about trying again", () => {
  it("marks an answer that is not an MCP tools list as one that would repeat", async () => {
    const { spec } = badToolsSpec();
    const result = await probeMcpServer(spec, 10_000);
    expect(result).toEqual({ ok: false, error: NOT_A_TOOLS_LIST, deterministic: "protocol" });
    expect(probeRetryable(result)).toBe(false);
  });

  it("marks a missing command and a program that exits with an error the same way", async () => {
    const missing = await probeMcpServer({ command: "/definitely/missing/atomic-mcp", args: [], env: {} }, 10_000);
    expect(missing).toMatchObject({ ok: false, deterministic: "spawn" });
    expect(probeRetryable(missing)).toBe(false);

    const exited = await probeMcpServer({ command: process.execPath, args: ["-e", "process.exit(3)"], env: {} }, 10_000);
    expect(exited).toEqual({ ok: false, error: "The server stopped before the MCP handshake finished.", deterministic: "exited" });
    expect(probeRetryable(exited)).toBe(false);
  });

  it("leaves a timeout, and a program that simply stopped, open to another try", async () => {
    const slow = await probeMcpServer({ command: process.execPath, args: ["--experimental-strip-types", fakeServer], env: { FAKE_MCP_MODE: "silent" } }, 150);
    expect(slow).toEqual({ ok: false, error: "The server did not answer in time." });
    expect(probeRetryable(slow)).toBe(true);

    const stopped = await probeMcpServer({ command: process.execPath, args: ["-e", "process.exit(0)"], env: {} }, 10_000);
    expect(stopped).toEqual({ ok: false, error: "The server stopped before the MCP handshake finished." });
    expect(probeRetryable(stopped)).toBe(true);
  });

  it("never retries a sign-in or an access notice, and has nothing to retry after an answer", () => {
    expect(probeRetryable({ ok: true, tools: [] })).toBe(true);
    expect(probeRetryable({ ok: false, error: "needs sign-in", signInRequired: true })).toBe(false);
    expect(probeRetryable({ ok: false, error: "no access", notice: "no access" })).toBe(false);
    expect(probeRetryable({ ok: false, error: "private server error" })).toBe(true);
  });
});

describe("a turn whose connector fails the same way every time", () => {
  function policy(probe?: (spec: unknown) => Promise<McpProbeResult>) {
    const waited: string[] = [];
    const reported: Array<[string, string | undefined]> = [];
    const lines: string[] = [];
    const health = new McpHealthStore({ log: () => {} });
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")), health,
      signalDir: () => scratch, specs: () => ({}), waits: [0, 0], log: (line) => lines.push(line),
      waiting: (threadId) => waited.push(threadId),
      reportUnavailable: (_thread, _detail, name, reason) => reported.push([name, reason]),
      ...(probe ? { probe: probe as never } : {}),
    });
    return { turn, waited, reported, lines, health };
  }

  it("starts the real connector once, not three times, and goes on without it", async () => {
    const { spec, starts } = badToolsSpec();
    const { turn, waited, reported, lines, health } = policy();

    expect(await turn.prepare({ higgsfield: spec }, "t-1", () => false)).toEqual({});
    expect(starts()).toBe(1);
    // No "retrying" note in the chat: nothing is being retried.
    expect(waited).toEqual([]);
    expect(reported).toEqual([["higgsfield", "- higgsfield: " + NOT_A_TOOLS_LIST]]);
    expect(lines).toEqual(['[mcp] "higgsfield" discovery attempt failed: ' + NOT_A_TOOLS_LIST]);
    // The health back-off leaves it out of the next turns.
    expect(health.mountable("higgsfield", spec)).toBe(false);
    expect(await turn.prepare({ higgsfield: spec }, "t-1", () => false)).toEqual({});
    expect(starts()).toBe(1);
  }, 30_000);

  it("tries a missing command or an error exit once", async () => {
    for (const deterministic of ["spawn", "exited"] as const) {
      let calls = 0;
      const { turn, waited } = policy(async () => { calls++; return { ok: false, error: "would not start", deterministic }; });
      expect(await turn.prepare({ ["srv-" + deterministic]: { command: "npx", args: ["-y", deterministic], env: {} } }, "t-1", () => false)).toEqual({});
      expect(calls).toBe(1);
      expect(waited).toEqual([]);
    }
  });

  it("still gives a slow start its three attempts, and mounts it when one answers", async () => {
    let calls = 0;
    const { turn, waited } = policy(async () => { calls++; return calls < 3 ? { ok: false, error: "The server did not answer in time." } : { ok: true, tools: [] }; });
    expect(Object.keys(await turn.prepare({ slow: { command: "npx", args: ["-y", "slow"], env: {} } }, "t-1", () => false))).toEqual(["slow"]);
    expect(calls).toBe(3);
    expect(waited).toEqual(["t-1"]);
  });
});
