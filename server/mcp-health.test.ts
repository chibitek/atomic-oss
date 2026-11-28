import { describe, expect, it } from "vitest";

import { MCP_FAILURE_BACKOFF_MS, McpHealthStore } from "./mcp-health.ts";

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
});
