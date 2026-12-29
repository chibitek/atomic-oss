// A failing connector's back-off must outlive the app. Atomic updates almost
// daily, and while the back-off lived only in memory every restart forgot it,
// so the first turns after each update waited on the same broken connector
// again. It is now kept in the data folder; editing the connector (a
// different command, arguments or address) starts it clean.
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MCP_FAILURE_BACKOFF_MS, McpHealthStore } from "./mcp-health.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const higgsfield = { command: "npx", args: ["-y", "higgsfield-mcp"], env: {} };
const START = Date.parse("2026-12-23T17:00:00Z");

let scratch: string;
let path: string;
let now: number;
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "omb-mcp-health-"));
  path = join(scratch, "data", "mcp-health.json");
  now = START;
});
afterEach(async () => removeTempDir(scratch));

/** A store as the app builds it at start: same file, nothing in memory. */
function restart(lines: string[] = []): McpHealthStore {
  return new McpHealthStore({ path, now: () => now, log: (line) => lines.push(line) });
}

describe("McpHealthStore across restarts", () => {
  it("still leaves a failing server out after a restart, and keeps climbing the back-off", () => {
    restart().noteFailed("higgsfield", higgsfield, "start-failed", undefined, { reason: "discovery-failed" });

    now += 30_000;
    const second = restart();
    expect(second.mountable("higgsfield", higgsfield)).toBe(false);
    expect(second.unavailableKind("higgsfield", higgsfield)).toBe("start-failed");
    expect(second.notice("higgsfield", higgsfield)).toMatch(/would not start.*Last attempt: it failed Atomic's connection check\./);

    // The first wait runs out; the next failure is the second, not the first again.
    now = START + MCP_FAILURE_BACKOFF_MS[0];
    expect(second.mountable("higgsfield", higgsfield)).toBe(true);
    second.noteFailed("higgsfield", higgsfield, "start-failed");
    const failedAt = now;

    now = failedAt + MCP_FAILURE_BACKOFF_MS[1] - 1_000;
    expect(restart().mountable("higgsfield", higgsfield)).toBe(false);
    now = failedAt + MCP_FAILURE_BACKOFF_MS[1];
    expect(restart().mountable("higgsfield", higgsfield)).toBe(true);
  });

  it("starts an edited server clean, and forgets the old entry on disk", () => {
    restart().noteFailed("higgsfield", higgsfield, "start-failed");
    const edited = { ...higgsfield, args: ["-y", "higgsfield-mcp@2"] };

    const second = restart();
    expect(second.mountable("higgsfield", higgsfield)).toBe(false);
    expect(second.mountable("higgsfield", edited)).toBe(true);
    expect(second.notice("higgsfield", edited)).toBeUndefined();

    // Gone for good, not just skipped by this process.
    expect(readFileSync(path, "utf8")).not.toContain("higgsfield");
    expect(restart().notice("higgsfield")).toBeUndefined();
  });

  it("forgets a server that answered", () => {
    restart().noteFailed("higgsfield", higgsfield, "crashed");
    now += 1_000;
    restart().noteOk("higgsfield");
    const third = restart();
    expect(third.mountable("higgsfield", higgsfield)).toBe(true);
    expect(third.notice("higgsfield", higgsfield)).toBeUndefined();
  });

  it("treats a missing or unreadable file as nothing known, and writes a good one over it", () => {
    expect(existsSync(path)).toBe(false);
    const lines: string[] = [];
    const first = restart(lines);
    expect(first.mountable("higgsfield", higgsfield)).toBe(true);
    first.noteFailed("higgsfield", higgsfield, "start-failed");
    expect(existsSync(path)).toBe(true);

    for (const broken of ["", "{ not json", "[]", "null", JSON.stringify({ version: 1, servers: "nope" })]) {
      writeFileSync(path, broken);
      const store = restart(lines);
      expect(store.mountable("higgsfield", higgsfield)).toBe(true);
      expect(store.notice("higgsfield", higgsfield)).toBeUndefined();
    }

    const fresh = restart();
    fresh.noteFailed("higgsfield", higgsfield, "start-failed");
    expect(restart().mountable("higgsfield", higgsfield)).toBe(false);
  });

  it("drops entries that could not have been written by this store", () => {
    restart().noteFailed("higgsfield", higgsfield, "start-failed");
    const good = (JSON.parse(readFileSync(path, "utf8")) as { servers: Array<Record<string, unknown>> }).servers[0]!;
    writeFileSync(path, JSON.stringify({ version: 1, servers: [
      { ...good, name: "no-fingerprint", fingerprint: 7 },
      { ...good, name: "odd-kind", kind: "sign-in-required" },
      // a clock that was far ahead must not leave a server out for days
      { ...good, name: "far-future", lastFailureAt: now + 86_400_000, retryAt: now + 86_400_000 + 120_000 },
      { ...good, name: "long-wait", retryAt: now + 7 * 86_400_000 },
      { ...good, name: "odd-detail", detail: { reason: "rm -rf", code: "x" } },
      "not an entry",
      good,
    ] }));

    const store = restart();
    for (const name of ["no-fingerprint", "odd-kind", "far-future", "long-wait"]) expect(store.mountable(name, higgsfield)).toBe(true);
    expect(store.mountable("higgsfield", higgsfield)).toBe(false);
    // The entry is kept, the detail it could not have written is not.
    expect(store.mountable("odd-detail", higgsfield)).toBe(false);
    expect(store.notice("odd-detail", higgsfield)).not.toContain("Last attempt");
  });

  it("writes nothing when it is given no file (tests, tools)", () => {
    const store = new McpHealthStore({ now: () => now, log: () => {} });
    store.noteFailed("higgsfield", higgsfield, "start-failed");
    expect(existsSync(path)).toBe(false);
  });
});
