import { mkdtempSync, readdirSync, statSync, writeFileSync } from "node:fs";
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

  it("keeps a failure's reason as a fixed word and an exit code, and nothing else", () => {
    const dir = join(scratch, "signals");
    writeMcpAuthSignal(dir, { name: "azure", kind: "start-failed", at: 1_000, detail: { reason: "exited", code: 190 } });
    writeMcpAuthSignal(dir, { name: "pax8", kind: "start-failed", at: 2_000, detail: { reason: "timeout" } });
    // a foreign file may carry anything: unknown reasons, error text, odd codes
    writeFileSync(join(dir, "3000-1-evil-start-failed.signal.json"), JSON.stringify({ name: "evil", kind: "start-failed", at: 3_000, detail: { reason: "Bearer abc123", code: 1.5, stderr: "secret" } }));
    writeFileSync(join(dir, "4000-1-odd-start-failed.signal.json"), JSON.stringify({ name: "odd", kind: "start-failed", at: 4_000, detail: { reason: "exited", code: "190; rm -rf" } }));
    expect(drainMcpAuthSignals(dir)).toEqual([
      { name: "azure", kind: "start-failed", at: 1_000, detail: { reason: "exited", code: 190 } },
      { name: "pax8", kind: "start-failed", at: 2_000, detail: { reason: "timeout" } },
      { name: "evil", kind: "start-failed", at: 3_000 },
      { name: "odd", kind: "start-failed", at: 4_000, detail: { reason: "exited" } },
    ]);
  });

  it("is quiet when nothing was reported", () => {
    expect(drainMcpAuthSignals(join(scratch, "missing"))).toEqual([]);
    expect(() => writeMcpAuthSignal("", { name: "x", kind: "ok", at: 1 })).not.toThrow();
  });
});
