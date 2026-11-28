import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeMcpAuthSignal } from "./mcp-auth-signal.ts";
import { McpAuthStateStore } from "./mcp-auth-state.ts";
import { McpHealthStore } from "./mcp-health.ts";
import { mcpTurnPolicy } from "./mcp-turn.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const servers = {
  vercel: { command: "npx", args: ["-y", "mcp-remote", "https://mcp.vercel.com"], env: {} },
  notes: { command: "notes-mcp", args: [], env: {} },
};

describe("mcpTurnPolicy", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-turn-")); });
  afterEach(async () => removeTempDir(scratch));

  it("leaves a server that died under a turn out of the next one, tells the model and the Chief once, and lets it back after it answers", () => {
    let now = Date.parse("2026-10-25T00:00:00Z");
    const reported: Array<[string, string]> = [];
    const signalDir = join(scratch, "signals");
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")),
      health: new McpHealthStore({ now: () => now, log: () => {} }),
      signalDir: () => signalDir,
      specs: () => servers,
      reportUnavailable: (threadId, detail) => reported.push([threadId, detail]),
    });
    // the gate of a turn on t-1 could not start vercel; a second bot's gate hit the same wall
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "start-failed", at: now, threadId: "t-1" });
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "start-failed", at: now + 1, threadId: "t-2" });
    turn.sync();
    expect(reported).toEqual([["t-1", 'the "vercel" MCP server would not start; the turn ran on without its tools']]);
    expect(Object.keys(turn.mountable(servers))).toEqual(["notes"]);
    expect(turn.unavailable(servers)).toEqual([{ name: "vercel", kind: "start-failed" }]);
    // nothing new: no second report, and the server is tried again after the backoff
    turn.sync();
    expect(reported).toHaveLength(1);
    now += 2 * 60_000;
    expect(Object.keys(turn.mountable(servers))).toEqual(["vercel", "notes"]);
    expect(turn.unavailable(servers)).toEqual([]);
    // it answered: clean slate
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "ok", at: now, threadId: "t-3" });
    turn.sync();
    expect(reported).toHaveLength(1);
    expect(turn.unavailable(servers)).toEqual([]);
  });

  it("hands a refused Chibitek sign-in to the token refresh instead of the sign-in back-off", () => {
    const signalDir = join(scratch, "signals");
    const auth = new McpAuthStateStore(join(scratch, "auth.json"));
    const refused: string[] = [];
    const turn = mcpTurnPolicy({
      auth,
      health: new McpHealthStore({ log: () => {} }),
      signalDir: () => signalDir,
      specs: () => servers,
      reportUnavailable: () => {},
      credentialRefused: (name) => { refused.push(name); return name === "vercel"; },
    });
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "sign-in-required", at: Date.now(), threadId: "t-1" });
    writeMcpAuthSignal(signalDir, { name: "notes", kind: "sign-in-required", at: Date.now(), threadId: "t-1" });
    turn.sync();
    expect(refused.sort()).toEqual(["notes", "vercel"]);
    // vercel's refresh took over; notes (not signed in by Chibitek) backs off as before
    expect(auth.view("vercel", servers.vercel)).toBeUndefined();
    expect(auth.view("notes", servers.notes)).toMatchObject({ status: "backoff", failures: 1 });
  });
});
