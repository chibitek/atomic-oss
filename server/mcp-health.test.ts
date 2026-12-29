import { describe, expect, it } from "vitest";

import { MCP_FAILURE_BACKOFF_MS, MCP_STORM_MIN_SERVERS, MCP_STORM_RETRY_MS, McpHealthStore, describeMcpFailure } from "./mcp-health.ts";

const vercel = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.vercel.com"], env: {} };

function store(start = Date.parse("2026-10-24T17:00:00Z")) {
  let now = start;
  const lines: string[] = [];
  const health = new McpHealthStore({ now: () => now, log: (line) => lines.push(line) });
  return { health, lines, advance: (ms: number) => (now += ms), now: () => now };
}

describe("McpHealthStore", () => {
  it("leaves a server that would not start out of turns, then tries it again", () => {
    const { health, lines, advance } = store();
    expect(health.mountable("vercel", vercel)).toBe(true);
    health.noteFailed("vercel", vercel, "start-failed");
    expect(health.mountable("vercel", vercel)).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^\[mcp\] "vercel" would not start; turns run without it until \d\d:\d\d$/);
    expect(health.notice("vercel", vercel)).toMatch(/would not start, so bots are working without it for now\. Atomic tries it again at \d\d:\d\d\./);
    advance(MCP_FAILURE_BACKOFF_MS[0]);
    expect(health.mountable("vercel", vercel)).toBe(true);
    expect(health.notice("vercel", vercel)).toMatch(/tries it again on the next turn/);
  });

  it("waits longer after each failure, capped at an hour, and never stops for good", () => {
    const { health, advance } = store();
    const waits: number[] = [];
    for (let failure = 0; failure < 6; failure++) {
      health.noteFailed("vercel", vercel, "crashed");
      let waited = 0;
      while (!health.mountable("vercel", vercel)) waited += advance(60_000) && 60_000;
      waits.push(waited);
    }
    expect(waits).toEqual([...MCP_FAILURE_BACKOFF_MS, 60 * 60_000, 60 * 60_000]);
  });

  it("counts failures from starts that overlapped once, and clears on an answer", () => {
    const { health, lines, now } = store();
    health.noteFailed("vercel", vercel, "start-failed");
    health.noteFailed("vercel", vercel, "start-failed");
    expect(lines).toHaveLength(1);
    // An answer from a start that began before the failure does not clear it.
    health.noteOk("vercel", now() - 1);
    expect(health.mountable("vercel", vercel)).toBe(false);
    health.noteOk("vercel");
    expect(health.mountable("vercel", vercel)).toBe(true);
    expect(health.notice("vercel", vercel)).toBeUndefined();
  });

  it("starts an edited server clean, and ingests gate signals for configured servers only", () => {
    const { health, now } = store();
    const fresh = health.ingest([
      { name: "vercel", kind: "crashed", at: now(), threadId: "t-1" },
      { name: "removed", kind: "start-failed", at: now() },
      { name: "vercel", kind: "sign-in-required", at: now() },
      { name: "vercel", kind: "crashed", at: now(), threadId: "t-2" },
    ], { vercel });
    // one incident per new failure: the repeat inside the backoff is not one
    expect(fresh).toEqual([{ name: "vercel", kind: "crashed", at: now(), threadId: "t-1" }]);
    expect(health.unavailableKind("vercel", vercel)).toBe("crashed");
    expect(health.notice("vercel", vercel)).toMatch(/stopped working during a bot's turn/);
    expect(health.mountable("vercel", { ...vercel, command: "/usr/local/bin/vercel-mcp", args: [] })).toBe(true);
  });

  it("says why a server would not start, in fixed words, in the log and under the server in Settings", () => {
    const { health, lines } = store();
    health.noteFailed("azure", vercel, "start-failed", undefined, { reason: "exited", code: 190 });
    expect(lines[0]).toMatch(/^\[mcp\] "azure" would not start; turns run without it until \d\d:\d\d \(its program stopped with exit code 190\)$/);
    expect(health.notice("azure", vercel)).toMatch(/Atomic tries it again at \d\d:\d\d\. Last attempt: its program stopped with exit code 190\. Check its command/);
    expect(describeMcpFailure({ reason: "timeout" })).toBe("it did not answer within 25 seconds");
    expect(describeMcpFailure({ reason: "could-not-run" })).toMatch(/could not be started/);
    expect(describeMcpFailure({ reason: "no-tools" })).toMatch(/could not list its tools/);
    expect(describeMcpFailure(undefined)).toBeUndefined();
  });

  describe("several servers failing to start at once", () => {
    const names = ["omi-memory", "railway", "azure", "kimi-cu", "rea-2", "pax8"];
    const spec = (name: string) => ({ command: "npx", args: ["-y", name], env: {} });

    it("retries them soon and does not climb the back-off, because it was the computer and not the servers", () => {
      const { health, lines, advance } = store();
      for (const name of names) health.noteFailed(name, spec(name), "start-failed", undefined, { reason: "timeout" });
      // the first ones failed before the pattern was clear; they are retried early too
      for (const name of names) expect(health.mountable(name, spec(name)), name).toBe(false);
      advance(MCP_STORM_RETRY_MS);
      for (const name of names) expect(health.mountable(name, spec(name)), name).toBe(true);
      expect(lines.filter((line) => /servers would not start within/.test(line))).toHaveLength(1);
      expect(health.notice(names[0]!, spec(names[0]!))).toMatch(/tries it again on the next turn/);

      // a second failure of the same one is counted from the start of the back-off, not after the event
      health.noteFailed(names[0]!, spec(names[0]!), "start-failed", undefined, { reason: "timeout" });
      expect(health.notice(names[0]!, spec(names[0]!))).toMatch(/Several servers failed at the same moment/);
    });

    it("counts the very first servers of the event as ordinary failures until the pattern shows", () => {
      const { health, advance } = store();
      for (const name of names.slice(0, MCP_STORM_MIN_SERVERS - 1)) health.noteFailed(name, spec(name), "start-failed");
      advance(MCP_STORM_RETRY_MS);
      for (const name of names.slice(0, MCP_STORM_MIN_SERVERS - 1)) expect(health.mountable(name, spec(name))).toBe(false);
    });

    it("does not mistake failures spread over time for one event", () => {
      const { health, advance } = store();
      for (const [index, name] of names.entries()) {
        health.noteFailed(name, spec(name), "start-failed");
        if (index < names.length - 1) advance(2 * 60_000);
      }
      advance(MCP_STORM_RETRY_MS);
      // the oldest is past its two minutes, the newest is not: each kept its own back-off
      expect(health.mountable(names[0]!, spec(names[0]!))).toBe(true);
      expect(health.mountable(names.at(-1)!, spec(names.at(-1)!))).toBe(false);
    });

    it("stops excusing a server that keeps failing event after event", () => {
      const { health, advance } = store();
      const event = () => {
        for (const name of names) health.noteFailed(name, spec(name), "start-failed");
      };
      event();
      advance(MCP_STORM_RETRY_MS);
      event();
      advance(MCP_STORM_RETRY_MS);
      event();
      // third time: back to the normal back-off of its own
      advance(MCP_STORM_RETRY_MS);
      expect(health.mountable(names[0]!, spec(names[0]!))).toBe(false);
      advance(MCP_FAILURE_BACKOFF_MS[0]);
      expect(health.mountable(names[0]!, spec(names[0]!))).toBe(true);
    });

    it("is what ingest does with the signals a gate storm leaves behind", () => {
      const { health, now, advance } = store();
      const specs = Object.fromEntries(names.map((name) => [name, spec(name)]));
      health.ingest(names.map((name, index) => ({ name, kind: "start-failed" as const, at: now() + index * 20, detail: { reason: "timeout" as const } })), specs);
      advance(MCP_STORM_RETRY_MS + 200);
      for (const name of names) expect(health.mountable(name, specs[name]!), name).toBe(true);
    });
  });
});
