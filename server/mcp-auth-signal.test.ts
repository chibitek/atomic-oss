import { mkdtempSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { drainMcpAuthSignals, writeMcpAuthSignal } from "./mcp-auth-signal.ts";
import { removeTempDir } from "./testing/cleanup.ts";

describe("MCP auth signals", () => {
  let scratch: string;
  beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "omb-auth-signal-")); });
  afterEach(async () => removeTempDir(scratch));

  it("hands each signal over once, oldest first", () => {
    const dir = join(scratch, "signals");
    writeMcpAuthSignal(dir, { name: "vercel", kind: "ok", at: 2_000 });
    writeMcpAuthSignal(dir, { name: "railway-2", kind: "sign-in-required", at: 1_000 });
    writeMcpAuthSignal(dir, { name: "shop", kind: "start-failed", at: 3_000, threadId: "t-1" });
    if (process.platform !== "win32") {
      for (const file of readdirSync(dir)) expect(statSync(join(dir, file)).mode & 0o077).toBe(0);
    }
    expect(drainMcpAuthSignals(dir)).toEqual([
      { name: "railway-2", kind: "sign-in-required", at: 1_000 },
      { name: "vercel", kind: "ok", at: 2_000 },
      { name: "shop", kind: "start-failed", at: 3_000, threadId: "t-1" },
    ]);
    expect(drainMcpAuthSignals(dir)).toEqual([]);
  });

  it("is quiet when nothing was reported", () => {
    expect(drainMcpAuthSignals(join(scratch, "missing"))).toEqual([]);
    expect(() => writeMcpAuthSignal("", { name: "x", kind: "ok", at: 1 })).not.toThrow();
  });
});
