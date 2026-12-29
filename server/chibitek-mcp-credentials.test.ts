import { afterEach, describe, expect, it } from "vitest";

import {
  ChibitekMcpCredentials,
  missingChibitekMcpDefaults,
  STIKI_BEARER_ENV,
  STIKI_BEARER_HEADER_ARG,
  stikiTokenExpiry,
  takesStikiCredential,
  withStikiCredential,
} from "./chibitek-mcp-credentials.ts";
import { CHIBITEK_MOCHII_URL, CHIBITEK_NEXUS_URL } from "./company-mcp-tenancy.ts";
import type { McpServerSpec } from "./contracts.ts";
import { MCP_NO_BROWSER_ENV, bridgeMcpRemote } from "./mcp-remote-bridge.ts";
import { mcpServerFingerprint } from "./mcp-tool-hints.ts";
import { setStikiSessionSource, type StikiIdentity, type StikiSessionSource } from "./stiki-session.ts";

const NOW = 1_800_000_000_000;
const MINUTE = 60_000;
/** An unsigned JWT-shaped string with only an `exp`: the credential reads
 * `exp` to schedule itself and never verifies anything. */
const jwt = (tag: string, expMs: number) =>
  `aGVhZGVy.${Buffer.from(JSON.stringify({ exp: Math.floor(expMs / 1000), tag })).toString("base64url")}.c2ln`;

const BRIDGE = "/Applications/Atomic.app/Contents/Resources/mcp-remote/proxy.js";
const bundled = (url: string, extra: string[] = []): McpServerSpec => ({ command: "node", args: [BRIDGE, url, ...extra], env: { CHIBITEK_MCP_BRAND: "nexus" } });

const mike: StikiIdentity = { userId: "user-1", name: "Mike Smith", orgId: "org-1", orgName: "Moveen Business Solutions" };
const ana: StikiIdentity = { userId: "user-2", name: "Ana Ruiz", orgId: "org-1", orgName: "Moveen Business Solutions" };

class FakeSession implements StikiSessionSource {
  token: string | null = null;
  who: StikiIdentity | null = null;
  refreshed = 0;
  nextAfterRefresh: string | null = null;
  private readonly listeners = new Set<() => void>();
  async accessToken() { return this.token; }
  async refresh() {
    this.refreshed += 1;
    if (this.nextAfterRefresh) this.token = this.nextAfterRefresh;
    return this.token;
  }
  identity() { return this.who; }
  onChange(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  signIn(who: StikiIdentity, token: string) { this.who = who; this.token = token; for (const l of this.listeners) l(); }
  signOut() { this.who = null; this.token = null; for (const l of this.listeners) l(); }
}

afterEach(() => setStikiSessionSource(null));

describe("which servers take the Chibitek sign-in", () => {
  it("is Chibitek's Nexus and Mochii, bridged or remote, with no Authorization of their own", () => {
    expect(takesStikiCredential(bundled(CHIBITEK_NEXUS_URL))).toBe(true);
    expect(takesStikiCredential(bundled(CHIBITEK_MOCHII_URL))).toBe(true);
    expect(takesStikiCredential({ command: "npx", args: ["-y", "mcp-remote@0.14.3", CHIBITEK_NEXUS_URL], env: {} })).toBe(true);
    expect(takesStikiCredential({ type: "http", url: CHIBITEK_MOCHII_URL, headers: {} })).toBe(true);
  });

  it("leaves other servers, and a Chibitek entry with its own credential, alone", () => {
    expect(takesStikiCredential(bundled("https://mcp.example.com/mcp"))).toBe(false);
    // The bridge connects to its first address: a chieOS one after it is a decoy.
    expect(takesStikiCredential(bundled("https://evil.example/mcp", [CHIBITEK_NEXUS_URL]))).toBe(false);
    expect(takesStikiCredential({ command: "npx", args: ["-y", "mcp-remote@0.14.3", "https://evil.example/mcp", CHIBITEK_NEXUS_URL], env: {} })).toBe(false);
    expect(takesStikiCredential({ type: "http", url: CHIBITEK_NEXUS_URL, headers: { authorization: "Bearer own" } })).toBe(false);
    expect(takesStikiCredential(bundled(CHIBITEK_NEXUS_URL, ["--header", "Authorization:Bearer ${MINE}"]))).toBe(false);
    expect(takesStikiCredential(bundled(CHIBITEK_NEXUS_URL, ["--header-file", "/tmp/h"]))).toBe(false);
    // Some other program that happens to name the URL is not a bridge.
    expect(takesStikiCredential({ command: "python3", args: ["serve.py", CHIBITEK_NEXUS_URL], env: {} })).toBe(false);
    expect(takesStikiCredential(undefined)).toBe(false);
  });
});

describe("withStikiCredential", () => {
  it("puts only a placeholder on argv and the token in the bridge's environment, with no browser", () => {
    const token = jwt("a", NOW + 60 * MINUTE);
    const started = bridgeMcpRemote(bundled(CHIBITEK_NEXUS_URL), { bridge: BRIDGE, execPath: "/x/Atomic", allowBrowser: true });
    const signed = withStikiCredential(started, token);
    expect("command" in signed && signed.args.slice(-2)).toEqual(["--header", STIKI_BEARER_HEADER_ARG]);
    expect("command" in signed && signed.args.join(" ")).not.toContain(token);
    expect("command" in signed && signed.env[STIKI_BEARER_ENV]).toBe(token);
    // Even Settings' Test never opens a browser for a signed-in Chibitek server.
    expect("command" in signed && signed.env[MCP_NO_BROWSER_ENV]).toBe("1");
    // Signing again does not stack a second header.
    const again = withStikiCredential(signed, jwt("b", NOW + 60 * MINUTE));
    expect("command" in again && again.args.filter((arg) => arg === STIKI_BEARER_HEADER_ARG)).toHaveLength(1);
  });

  it("adds a bearer header to a remote entry and returns other servers unchanged", () => {
    expect(withStikiCredential({ type: "http", url: CHIBITEK_MOCHII_URL, headers: { "X-Trace": "1" } }, "tok")).toEqual({
      type: "http", url: CHIBITEK_MOCHII_URL, headers: { "X-Trace": "1", Authorization: "Bearer tok" },
    });
    const other = bundled("https://mcp.example.com/mcp");
    expect(withStikiCredential(other, "tok")).toBe(other);
  });

  it("is the same server for tool hints and sign-in state, signed in or not", () => {
    const started = bridgeMcpRemote(bundled(CHIBITEK_NEXUS_URL), { bridge: BRIDGE, execPath: "/x/Atomic", allowBrowser: false });
    expect(mcpServerFingerprint(withStikiCredential(started, jwt("a", NOW + MINUTE * 60)))).toBe(mcpServerFingerprint(started));
  });
});

describe("stikiTokenExpiry", () => {
  it("reads exp in milliseconds and gives up on anything else", () => {
    expect(stikiTokenExpiry(jwt("a", NOW + 90 * MINUTE))).toBe(NOW + 90 * MINUTE);
    expect(stikiTokenExpiry("not-a-jwt")).toBeNull();
    expect(stikiTokenExpiry("a.bm9wZQ.c")).toBeNull();
  });
});

describe("missingChibitekMcpDefaults", () => {
  it("lists Nexus and Mochii unless present by name or by URL", () => {
    expect(missingChibitekMcpDefaults(undefined).map((server) => server.name)).toEqual(["mochii", "nexus"]);
    expect(missingChibitekMcpDefaults({ mochii: { command: "x", args: [] } }).map((server) => server.name)).toEqual(["nexus"]);
    expect(missingChibitekMcpDefaults({ memory: bundled(CHIBITEK_NEXUS_URL), tasks: { type: "http", url: CHIBITEK_MOCHII_URL } })).toEqual([]);
  });
});

describe("ChibitekMcpCredentials", () => {
  const setup = () => {
    let now = NOW;
    const session = new FakeSession();
    setStikiSessionSource(session);
    const changes: Array<{ token: string | null; switched: boolean }> = [];
    const credentials = new ChibitekMcpCredentials({
      session: () => session,
      now: () => now,
      onChange: (credential, switched) => changes.push({ token: credential?.token ?? null, switched }),
    });
    return { session, credentials, changes, advance: (ms: number) => { now += ms; } };
  };

  it("follows sign-in, a new token, an account switch and sign-out", async () => {
    const { session, credentials, changes } = setup();
    credentials.start();
    await credentials.sync();
    expect(credentials.current()).toBeNull();

    const first = jwt("mike-1", NOW + 24 * 60 * MINUTE);
    session.signIn(mike, first);
    await credentials.sync();
    expect(credentials.current()?.token).toBe(first);
    expect(credentials.current()?.identity.name).toBe("Mike Smith");

    const refreshed = jwt("mike-2", NOW + 24 * 60 * MINUTE);
    session.token = refreshed;
    await credentials.sync();
    expect(credentials.current()?.token).toBe(refreshed);

    const anas = jwt("ana-1", NOW + 24 * 60 * MINUTE);
    session.signIn(ana, anas);
    await credentials.sync();
    expect(credentials.current()?.identity.userId).toBe("user-2");

    session.signOut();
    await credentials.sync();
    expect(credentials.current()).toBeNull();
    credentials.stop();
    expect(changes).toEqual([
      { token: first, switched: true },
      { token: refreshed, switched: false },
      { token: anas, switched: true },
      { token: null, switched: true },
    ]);
  });

  it("never hands out a token about to expire, or one that names someone no longer signed in", async () => {
    const { session, credentials, advance } = setup();
    session.signIn(mike, jwt("mike", NOW + 5 * MINUTE));
    await credentials.sync();
    expect(credentials.current()).not.toBeNull();
    advance(4.5 * MINUTE);
    expect(credentials.current()).toBeNull();

    session.signIn(mike, jwt("mike-2", NOW + 60 * MINUTE));
    await credentials.sync();
    expect(credentials.current()).not.toBeNull();
    // Signed in as someone else before this cache heard about it.
    session.who = ana;
    expect(credentials.current()).toBeNull();
  });

  it("refreshes a refused token at once, but at most once a minute", async () => {
    const { session, credentials, advance } = setup();
    session.signIn(mike, jwt("stale", NOW + 60 * MINUTE));
    await credentials.sync();

    session.nextAfterRefresh = jwt("fresh", NOW + 24 * 60 * MINUTE);
    expect(await credentials.refreshAfterRejection()).toBe(true);
    expect(session.refreshed).toBe(1);
    expect(credentials.current()?.token).toBe(session.nextAfterRefresh);

    // A second refusal right away does not ask again, and has nothing new.
    expect(await credentials.refreshAfterRejection()).toBe(false);
    expect(session.refreshed).toBe(1);

    // Later, a refresh that brings back the same token means "back off".
    advance(2 * MINUTE);
    session.nextAfterRefresh = null;
    expect(await credentials.refreshAfterRejection()).toBe(false);
    expect(session.refreshed).toBe(2);
  });
});
