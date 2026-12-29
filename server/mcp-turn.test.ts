import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeMcpAuthSignal } from "./mcp-auth-signal.ts";
import { McpAuthStateStore } from "./mcp-auth-state.ts";
import { McpHealthStore } from "./mcp-health.ts";
import { mcpRetryNote, mcpTurnPolicy, mcpUnavailableNotice } from "./mcp-turn.ts";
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
    expect(reported).toEqual([["t-1", 'The "vercel" connector is unavailable, so this request continues without it. Check it in Settings > Marketplace > MCP servers.']]);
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
    expect(auth.view("notes", servers.notes)).toMatchObject({ status: "needs-reconnect", failures: 1 });
  });
});

describe("turn discovery recovery", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-recovery-")); });
  afterEach(async () => removeTempDir(scratch));
  it("retries discovery, restores a recovered server, and reports only exhausted work", async () => {
    const reported: string[] = [];
    const attempts = new Map<string, number>();
    const turn = mcpTurnPolicy({ auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({log: () => {}}),
      signalDir: () => scratch, specs: () => servers, waits: [0, 0], reportUnavailable: (_thread, detail) => reported.push(detail),
      probe: async (spec) => {
        const name = 'command' in spec ? spec.command : spec.url;
        const count = (attempts.get(name) ?? 0) + 1; attempts.set(name, count);
        return name === "notes-mcp" && count === 3 ? {ok: true, tools: []} : {ok: false, error: "private server error"};
      },
    });
    expect(Object.keys(await turn.prepare(servers, "thread", () => false))).toEqual(["notes"]);
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain('The "vercel" connector is unavailable, so this request continues without it');
    expect(reported[0]).not.toContain("private server error");
    expect(attempts.get("npx")).toBe(3);
  });
  it("respects sign-in and health backoff rather than creating reconnect storms, without a chat notice", async () => {
    const auth = new McpAuthStateStore(join(scratch, "auth.json"));
    const health = new McpHealthStore({log: () => {}});
    auth.markNeedsReconnect("notes", servers.notes);
    health.noteFailed("vercel", servers.vercel, "start-failed");
    let calls = 0;
    const reported: string[] = [];
    const turn = mcpTurnPolicy({auth, health, signalDir: () => scratch, specs: () => servers,
      probe: async () => { calls++; return {ok: true, tools: []}; }, reportUnavailable: (_thread, detail) => reported.push(detail)});
    expect(await turn.prepare(servers, "thread", () => false)).toEqual({});
    expect(calls).toBe(0);
    // already known unavailable: Settings and the model's context say so, the chat does not repeat it every turn
    expect(reported).toHaveLength(0);
    expect(turn.unavailable(servers)).toHaveLength(2);
  });
});

it("does not mount or report a server removed while discovery was running", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-mcp-revoke-"));
  try {
    let configured = servers;
    const reported: string[] = [];
    const turn = mcpTurnPolicy({auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({log: () => {}}),
      signalDir: () => scratch, specs: () => servers, reportUnavailable: (_thread, detail) => reported.push(detail),
      probe: async () => { configured = {} as typeof servers; return {ok: true, tools: []}; }});
    expect(await turn.prepare(servers, "thread", () => false, () => configured)).toEqual({});
    expect(reported).toEqual([]);
  } finally { await removeTempDir(scratch); }
});

describe("shared connector recovery", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-flight-")); });
  afterEach(async () => removeTempDir(scratch));

  const policy = (probe: (spec: unknown) => Promise<{ ok: true; tools: [] } | { ok: false; error: string }>, extra: { waits?: number[] } = {}) => {
    const reported: Array<[string, string, string]> = [];
    const waited: string[] = [];
    const health = new McpHealthStore({ log: () => {} });
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")), health,
      signalDir: () => scratch, specs: () => servers, waits: extra.waits ?? [0, 0],
      reportUnavailable: (threadId, detail, name) => reported.push([threadId, detail, name]),
      waiting: (threadId) => waited.push(threadId),
      probe: probe as never,
    });
    return { turn, reported, waited, health };
  };

  it("runs one recovery per connector for concurrent turns and tells each thread once", async () => {
    let calls = 0;
    const { turn, reported, waited } = policy(async () => { calls++; return { ok: false, error: "down" }; });
    const only = { vercel: servers.vercel };
    const [a, b] = await Promise.all([turn.prepare(only, "t-1", () => false), turn.prepare(only, "t-2", () => false)]);
    expect(a).toEqual({});
    expect(b).toEqual({});
    // three attempts in total, not three per turn
    expect(calls).toBe(3);
    expect(waited.sort()).toEqual(["t-1", "t-2"]);
    expect(reported.map(([thread, , name]) => [thread, name]).sort()).toEqual([["t-1", "vercel"], ["t-2", "vercel"]]);
  });

  it("books a shared recovery's success once and mounts it for every waiter", async () => {
    let calls = 0;
    const { turn, health } = policy(async () => { calls++; return calls === 2 ? { ok: true, tools: [] } : { ok: false, error: "down" }; });
    const only = { vercel: servers.vercel };
    const [a, b] = await Promise.all([turn.prepare(only, "t-1", () => false), turn.prepare(only, "t-2", () => false)]);
    expect(Object.keys(a)).toEqual(["vercel"]);
    expect(Object.keys(b)).toEqual(["vercel"]);
    expect(calls).toBe(2);
    expect(health.mountable("vercel", servers.vercel)).toBe(true);
  });

  it("gives unattended turns one attempt with no waits, then backs the connector off", async () => {
    let calls = 0;
    const { turn, reported, waited, health } = policy(async () => { calls++; return { ok: false, error: "down" }; }, { waits: [60_000, 60_000] });
    const started = Date.now();
    expect(await turn.prepare({ vercel: servers.vercel }, "routine", () => false, undefined, { quick: true })).toEqual({});
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(calls).toBe(1);
    expect(waited).toEqual([]);
    expect(reported).toHaveLength(1);
    expect(reported[0]![2]).toBe("vercel");
    expect(health.mountable("vercel", servers.vercel)).toBe(false);
  });

  it("does not queue an unattended turn behind a recovery another turn is running", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const { turn, reported } = policy(async () => { calls++; await gate; return { ok: true, tools: [] }; });
    const only = { vercel: servers.vercel };
    const attended = turn.prepare(only, "person", () => false);
    expect(await turn.prepare(only, "routine", () => false, undefined, { quick: true })).toEqual({});
    expect(reported).toEqual([]);
    release();
    expect(Object.keys(await attended)).toEqual(["vercel"]);
    expect(calls).toBe(1);
  });

  it("stops retrying when every waiting turn is cancelled", async () => {
    let calls = 0;
    let stop = false;
    const { turn, health } = policy(async () => { calls++; return { ok: false, error: "down" }; }, { waits: [400, 400] });
    const pending = turn.prepare({ vercel: servers.vercel }, "t-1", () => stop);
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop = true;
    expect(await pending).toEqual({});
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(calls).toBe(1);
    // a cancelled recovery books nothing
    expect(health.mountable("vercel", servers.vercel)).toBe(true);
  });
});

it("posts the Retrying note to a thread at most once per window", async () => {
  const scratch = mkdtempSync(join(tmpdir(), "omb-mcp-note-"));
  try {
    let now = 0;
    const waited: string[] = [];
    const turn = mcpTurnPolicy({ auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({ log: () => {}, now: () => now }),
      signalDir: () => scratch, specs: () => servers, waits: [0, 0], now: () => now, waitingWindowMs: 60_000,
      reportUnavailable: () => {}, waiting: (threadId) => waited.push(threadId), probe: async () => ({ ok: false, error: "down" }) });
    await turn.prepare(servers, "t-1", () => false);
    // both servers failed together: one note, not two
    expect(waited).toEqual(["t-1"]);
    now += 10 * 60_000; // past both the 2 min health backoff and the note window
    await turn.prepare(servers, "t-1", () => false);
    expect(waited).toEqual(["t-1", "t-1"]);
    now += 30_000;
    // the second failure backs them off 10 min: no probe, so no note
    await turn.prepare(servers, "t-1", () => false);
    expect(waited).toEqual(["t-1", "t-1"]);
  } finally { await removeTempDir(scratch); }
});

describe("discovery on a busy machine", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-busy-")); });
  afterEach(async () => removeTempDir(scratch));
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["srv" + i, { command: "npx", args: ["-y", "srv" + i], env: {} }]));
  const base = (extra: Partial<Parameters<typeof mcpTurnPolicy>[0]>) => mcpTurnPolicy({
    auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({ log: () => {} }),
    signalDir: () => scratch, specs: () => many, reportUnavailable: () => {}, log: () => {}, waits: [0, 0], ...extra,
  });

  it("starts only a few connectors at once instead of all of them together", async () => {
    let active = 0; let peak = 0;
    const turn = base({ probeConcurrency: 3, probe: async () => { active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--; return { ok: true, tools: [] }; } });
    expect(Object.keys(await turn.prepare(many, "t-1", () => false))).toHaveLength(12);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it("gives an attended probe more room than the old 8 s, and an unattended one the default", async () => {
    const seen: Array<number | undefined> = [];
    const only = { srv0: many.srv0! };
    const turn = base({ probe: async (_spec, timeoutMs) => { seen.push(timeoutMs); return { ok: true, tools: [] }; } });
    await turn.prepare(only, "person", () => false);
    const quick = base({ probe: async (_spec, timeoutMs) => { seen.push(timeoutMs); return { ok: true, tools: [] }; } });
    await quick.prepare(only, "routine", () => false, undefined, { quick: true });
    expect(seen).toEqual([15_000, undefined]);
  });

  it("does not start a connector again for the next turn while its last answer is fresh", async () => {
    let now = 0; let calls = 0;
    const only = { srv0: many.srv0! };
    const turn = base({ now: () => now, okTtlMs: 60_000, probe: async () => { calls++; return { ok: true, tools: [] }; } });
    await turn.prepare(only, "t-1", () => false);
    now += 30_000;
    expect(Object.keys(await turn.prepare(only, "t-2", () => false))).toEqual(["srv0"]);
    expect(calls).toBe(1);
    now += 31_000;
    await turn.prepare(only, "t-3", () => false);
    expect(calls).toBe(2);
  });

  it("does not reuse a fresh answer after the connector's settings change", async () => {
    let calls = 0;
    const only = { srv0: many.srv0! };
    const turn = base({ probe: async () => { calls++; return { ok: true, tools: [] }; } });
    await turn.prepare(only, "t-1", () => false);
    await turn.prepare({ srv0: { ...many.srv0!, args: ["-y", "other"] } }, "t-2", () => false);
    expect(calls).toBe(2);
  });

  it("names the slow connector and its plain reason for the retry note, and logs every failed attempt", async () => {
    const notes: Array<ReadonlyArray<{ name: string; reason: string }> | undefined> = [];
    const lines: string[] = [];
    let calls = 0;
    const only = { srv0: many.srv0! };
    const turn = base({ log: (line) => lines.push(line), waiting: (_thread, held) => notes.push(held),
      probe: async () => { calls++; return calls < 3 ? { ok: false, error: "The server did not answer in time." } : { ok: true, tools: [] }; } });
    expect(Object.keys(await turn.prepare(only, "t-1", () => false))).toEqual(["srv0"]);
    expect(notes).toEqual([[{ name: "srv0", reason: "The server did not answer in time." }]]);
    expect(lines).toEqual(Array(2).fill('[mcp] "srv0" discovery attempt failed: The server did not answer in time.'));
  });

  it("hands the plain reason to the blocked-work report when every attempt fails, and leaves the other connectors mounted", async () => {
    const reported: Array<[string, string | undefined]> = [];
    const two = { srv0: many.srv0!, srv1: many.srv1! };
    const turn = base({ reportUnavailable: (_t, _d, name, reason) => reported.push([name, reason]),
      probe: async (spec) => ("args" in spec && spec.args.includes("srv0") ? { ok: false, error: "The server did not answer in time." } : { ok: true, tools: [] }) });
    expect(Object.keys(await turn.prepare(two, "t-1", () => false))).toEqual(["srv1"]);
    expect(reported).toEqual([["srv0", "- srv0: The server did not answer in time."]]);
  });
});

describe("mcpRetryNote", () => {
  it("is progress, not a failed call, and always carries output", () => {
    const note = mcpRetryNote([{ name: "heygen", reason: "The server did not answer in time." }]);
    expect(note.ok).toBe(true);
    expect(note.name).toBe("Checking connectors: retrying heygen");
    expect(note.output).toContain("- heygen: The server did not answer in time.");
    expect(note.output).toContain("continues without that connector");
    expect(mcpRetryNote().name).toBe("Checking connectors: retrying a slow one");
    expect(mcpRetryNote().output.length).toBeGreaterThan(0);
  });
});

describe("quiet connector notices", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-mcp-quiet-")); });
  afterEach(async () => removeTempDir(scratch));

  it("does not repeat a sign-in or back-off notice at the start of every turn", async () => {
    const auth = new McpAuthStateStore(join(scratch, "auth.json"));
    const health = new McpHealthStore({ log: () => {} });
    auth.markNeedsReconnect("notes", servers.notes);
    health.noteFailed("vercel", servers.vercel, "start-failed");
    const reported: string[] = [];
    const turn = mcpTurnPolicy({ auth, health, signalDir: () => scratch, specs: () => servers, log: () => {},
      probe: async () => ({ ok: true, tools: [] }), reportUnavailable: (_thread, detail) => reported.push(detail) });
    for (let i = 0; i < 5; i++) expect(await turn.prepare(servers, "thread", () => false)).toEqual({});
    expect(reported).toEqual([]);
  });

  it("collapses several connectors that fail discovery in one turn into one notice, and posts it once per window", async () => {
    const reported: Array<[string, string, string | undefined]> = [];
    const three = { ...servers, heygen: { command: "heygen-mcp", args: [], env: {} } };
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({ log: () => {} }),
      signalDir: () => scratch, specs: () => three, waits: [0, 0], log: () => {}, okTtlMs: 0,
      probe: async (spec) => ("command" in spec && spec.command === "notes-mcp" ? { ok: true, tools: [] } : { ok: false, error: "The server did not answer in time." }),
      reportUnavailable: (_thread, detail, name, reason) => reported.push([detail, name, reason]),
    });
    expect(Object.keys(await turn.prepare(three, "t-1", () => false))).toEqual(["notes"]);
    expect(reported).toHaveLength(1);
    expect(reported[0]![0]).toBe('2 connectors are unavailable ("heygen", "vercel"), so this request continues without them. Check them in Settings > Marketplace > MCP servers.');
    expect(reported[0]![1]).toBe("heygen, vercel");
    expect(reported[0]![0]).not.toContain("Work requiring");
    // the next turns leave them out for their back-off and say nothing more
    await turn.prepare(three, "t-1", () => false);
    await turn.prepare(three, "t-1", () => false);
    expect(reported).toHaveLength(1);
  });

  it("collapses several connectors that broke under one turn into one notice from sync", () => {
    const signalDir = join(scratch, "signals");
    const reported: Array<[string, string, string]> = [];
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({ log: () => {} }),
      signalDir: () => signalDir, specs: () => ({ ...servers, heygen: { command: "heygen-mcp", args: [], env: {} } }),
      reportUnavailable: (threadId, detail, name) => reported.push([threadId, detail, name]),
    });
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "start-failed", at: 1, threadId: "t-1" });
    writeMcpAuthSignal(signalDir, { name: "heygen", kind: "crashed", at: 2, threadId: "t-1" });
    turn.sync();
    expect(reported).toHaveLength(1);
    expect(reported[0]![0]).toBe("t-1");
    expect(reported[0]![2]).toBe("heygen, vercel");
    expect(reported[0]![1]).toContain("2 connectors are unavailable");
  });

  it("still tells a routine when a tool call failed against a broken connector", () => {
    const signalDir = join(scratch, "signals");
    const flags: Array<boolean | undefined> = [];
    const turn = mcpTurnPolicy({
      auth: new McpAuthStateStore(join(scratch, "auth.json")), health: new McpHealthStore({ log: () => {} }),
      signalDir: () => signalDir, specs: () => servers,
      reportUnavailable: (_thread, _detail, _name, _reason, toolCallFailed) => flags.push(toolCallFailed),
    });
    writeMcpAuthSignal(signalDir, { name: "vercel", kind: "start-failed", at: 1, threadId: "t-1", toolCallFailed: true });
    turn.sync();
    expect(flags).toEqual([true]);
  });

  it("writes the notice as a status line, never as blocked work", () => {
    expect(mcpUnavailableNotice(["railway-2"])).toBe('The "railway-2" connector is unavailable, so this request continues without it. Check it in Settings > Marketplace > MCP servers.');
    expect(mcpUnavailableNotice(["railway-2", "heygen"])).not.toMatch(/blocked|Work requiring/);
  });
});
