import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { STIKI_BEARER_ENV } from "./chibitek-mcp-credentials.ts";
import { createChibitekMcpSignIn, type ChibitekMcpSignIn } from "./chibitek-mcp-signin.ts";
import { CHIBITEK_MOCHII_URL, CHIBITEK_NEXUS_URL } from "./company-mcp-tenancy.ts";
import type { McpServerSpec } from "./contracts.ts";
import { setStikiSessionSource, type StikiIdentity, type StikiSessionSource } from "./stiki-session.ts";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const jwt = (tag: string) => `aGVhZGVy.${Buffer.from(JSON.stringify({ exp: Math.floor((NOW + 24 * HOUR) / 1000), tag })).toString("base64url")}.c2ln`;
const BRIDGE = "/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js";

const mike: StikiIdentity = { userId: "user-1", name: "Mike Smith", orgId: "org-1", orgName: "Moveen Business Solutions" };
const ana: StikiIdentity = { userId: "user-2", name: "Ana Ruiz", orgId: "org-1", orgName: "Moveen Business Solutions" };

class FakeSession implements StikiSessionSource {
  token: string | null = null;
  who: StikiIdentity | null = null;
  nextAfterRefresh: string | null = null;
  private readonly listeners = new Set<() => void>();
  async accessToken() { return this.token; }
  async refresh() { if (this.nextAfterRefresh) this.token = this.nextAfterRefresh; return this.token; }
  identity() { return this.who; }
  onChange(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  signIn(who: StikiIdentity, token: string) { this.who = who; this.token = token; for (const l of this.listeners) l(); }
}

let dataDir: string;
let session: FakeSession;
let servers: Record<string, unknown>;
let signInRequired: string[];
let allowed: boolean;
let signIn: ChibitekMcpSignIn;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "chibitek-mcp-signin-"));
  session = new FakeSession();
  setStikiSessionSource(session);
  servers = {};
  signInRequired = [];
  allowed = true;
  signIn = createChibitekMcpSignIn({
    dataDir,
    session: () => session,
    servers: () => servers,
    mayInstall: () => allowed,
    bridge: () => BRIDGE,
    persist: async (next) => { servers = next; },
    authState: () => ({ noteOk: () => {}, noteSignInRequired: (name) => void signInRequired.push(name) }),
    notices: () => ({ clear: () => {} }),
    changed: () => {},
    log: () => {},
    now: () => NOW,
  });
  signIn.start();
});

afterEach(() => {
  signIn.credentials.stop();
  setStikiSessionSource(null);
  rmSync(dataDir, { recursive: true, force: true });
});

describe("signing in to Atomic with Chibitek", () => {
  it("installs Nexus and Mochii on the bundled bridge, signed in, with no setup step", async () => {
    session.signIn(mike, jwt("a"));
    await vi.waitFor(() => expect(Object.keys(servers).sort()).toEqual(["mochii", "nexus"]));
    expect(servers.nexus).toEqual({ command: "node", args: [BRIDGE, CHIBITEK_NEXUS_URL], env: { CHIBITEK_MCP_BRAND: "nexus" }, enabled: true });
    expect((servers.mochii as McpServerSpec & { args: string[] }).args).toEqual([BRIDGE, CHIBITEK_MOCHII_URL]);
    const start = signIn.credentialed(servers.nexus as McpServerSpec) as { env: Record<string, string> };
    expect(start.env[STIKI_BEARER_ENV]).toBe(jwt("a"));
    expect(signIn.signedInAs(servers.mochii as McpServerSpec)).toEqual({ name: "Mike Smith" });
  });

  it("installs once per person: a server they removed stays removed; another person gets their own", async () => {
    session.signIn(mike, jwt("a"));
    await vi.waitFor(() => expect(Object.keys(servers)).toHaveLength(2));
    servers = {};
    expect(await signIn.install()).toEqual([]);
    expect(servers).toEqual({});
    session.signIn(ana, jwt("b"));
    await vi.waitFor(() => expect(Object.keys(servers).sort()).toEqual(["mochii", "nexus"]));
  });

  it("installs nothing the organisation's policy (or a hosted workspace) does not allow", async () => {
    allowed = false;
    session.signIn(mike, jwt("a"));
    await vi.waitFor(() => expect(signIn.credentials.current()?.identity.userId).toBe("user-1"));
    expect(await signIn.install()).toEqual([]);
    expect(servers).toEqual({});
  });
});

describe("a refused Chibitek token", () => {
  it("is refreshed and the Settings probe tried once more, never a browser", async () => {
    session.signIn(mike, jwt("a"));
    await vi.waitFor(() => expect(Object.keys(servers)).toHaveLength(2));
    session.nextAfterRefresh = jwt("b");
    const run = vi.fn<() => Promise<{ ok: boolean; signInRequired?: true }>>()
      .mockResolvedValueOnce({ ok: false, signInRequired: true })
      .mockResolvedValueOnce({ ok: true });
    expect(await signIn.probe(servers.nexus as McpServerSpec, run)).toEqual({ ok: true });
    expect(run).toHaveBeenCalledTimes(2);
    expect(signIn.credentials.current()?.token).toBe(jwt("b"));
  });

  it("falls back to the usual sign-in back-off when the refresh brings nothing new", async () => {
    session.signIn(mike, jwt("a"));
    await vi.waitFor(() => expect(Object.keys(servers)).toHaveLength(2));
    expect(signIn.refused("nexus", servers.nexus as McpServerSpec)).toBe(true);
    await vi.waitFor(() => expect(signInRequired).toEqual(["nexus"]));
  });

  it("is not taken over for a server the sign-in does not cover", () => {
    expect(signIn.refused("other", { command: "node", args: [BRIDGE, "https://mcp.example.com/mcp"], env: {} })).toBe(false);
  });
});
