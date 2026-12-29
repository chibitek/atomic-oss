import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { McpAuthStateStore } from "./mcp-auth-state.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const MIN = 60_000;
const railway = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.railway.com"], env: {} };
const vercel = { command: "npx", args: ["-y", "mcp-remote", "https://mcp.vercel.com"], env: {} };

describe("McpAuthStateStore", () => {
  let scratch: string;
  let file: string;
  let clock: number;
  const store = () => new McpAuthStateStore(file, () => clock);

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "omb-auth-state-"));
    file = join(scratch, "mcp-auth-state.json");
    clock = 1_000_000;
  });
  afterEach(async () => removeTempDir(scratch));

  it("records missing sign-in once across elapsed retries and restarts until Reconnect succeeds", () => {
    for (const wait of [1, 5, 30, 120, 1440]) {
      store().noteSignInRequired("railway-2", railway);
      expect(store().view("railway-2")).toEqual({ status: "needs-reconnect", failures: 1 });
      clock += wait * MIN;
      expect(store().mountable("railway-2", railway)).toBe(false);
    }
    store().noteOk("railway-2");
    expect(store().mountable("railway-2", railway)).toBe(true);
    expect(store().view("railway-2")).toBeUndefined();
  });

  it("loads legacy retry state as one unavailable state without retrying OAuth", () => {
    store().noteSignInRequired("railway-2", railway);
    const data = JSON.parse(readFileSync(file, "utf8"));
    data.servers["railway-2"] = { ...data.servers["railway-2"], needsReconnect: undefined, failures: 4, retryAt: clock - 1 };
    writeFileSync(file, JSON.stringify(data));
    expect(store().mountable("railway-2", railway)).toBe(false);
    expect(store().view("railway-2")).toEqual({ status: "needs-reconnect", failures: 1 });
  });

  it("skips only the failing connector", () => {
    const state = store();
    state.noteSignInRequired("railway-2", railway);
    expect(state.mountable("railway-2", railway)).toBe(false);
    expect(state.mountable("vercel", vercel)).toBe(true);
  });

  it("counts turns that failed together as one attempt", () => {
    const state = store();
    state.noteSignInRequired("railway-2", railway, clock);
    state.noteSignInRequired("railway-2", railway, clock + 5);
    state.noteSignInRequired("railway-2", railway, clock + 10);
    expect(state.view("railway-2")).toEqual({ status: "needs-reconnect", failures: 1 });
  });

  it("starts over when the server's address or arguments change", () => {
    const state = store();
    state.markNeedsReconnect("railway-2", railway);
    const moved = { ...railway, args: ["-y", "mcp-remote", "https://backboard.railway.com/mcp"] };
    expect(state.mountable("railway-2", moved)).toBe(true);
    expect(state.view("railway-2")).toBeUndefined();
  });

  it("treats the npx entry and its bridged form as the same server", () => {
    const state = store();
    state.noteSignInRequired("railway-2", railway);
    const bridged = { command: "/Applications/Atomic.app/Contents/MacOS/Atomic", args: ["/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js", "https://mcp.railway.com"], env: { ELECTRON_RUN_AS_NODE: "1", ATOMIC_MCP_NO_BROWSER: "1" } };
    expect(state.mountable("railway-2", bridged)).toBe(false);
  });

  it("survives a restart and writes owner-only", () => {
    store().markNeedsReconnect("railway-2", railway);
    expect(store().view("railway-2", railway)).toEqual({ status: "needs-reconnect", failures: 1 });
    expect(JSON.parse(readFileSync(file, "utf8")).version).toBe(1);
  });

  it("ingests gate signals: an older success does not clear a newer failure", () => {
    const state = store();
    state.ingest([
      { name: "railway-2", kind: "sign-in-required", at: clock },
      { name: "vercel", kind: "sign-in-required", at: clock },
      { name: "unknown", kind: "sign-in-required", at: clock },
    ], { "railway-2": railway, vercel });
    state.ingest([
      { name: "railway-2", kind: "ok", at: clock - 1 },
      { name: "vercel", kind: "ok", at: clock + 1 },
    ], { "railway-2": railway, vercel });
    expect(state.view("railway-2")?.status).toBe("needs-reconnect");
    expect(state.view("vercel")).toBeUndefined();
    expect(state.view("unknown")).toBeUndefined();
  });
});
