// Sign in with Chibitek: the deep link is parsed strictly, the PKCE verifier
// is single use and expires, the exchange and refresh follow Stiki's contract
// (the durable session rotates), and the tokens only ever live under the
// stikiSession credential key.
import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  STIKI_PENDING_TTL_MS,
  STIKI_SESSION_CREDENTIAL_KEY,
  createPkcePair,
  createStikiSignIn,
  decodeStikiTokenRequest,
  stikiCallbackFromCommandLine,
  stikiCallbackFromDeepLink,
  stikiErrorCode,
  stikiIdentityFromToken,
  stikiSessionMessage,
  stikiSignInUrl,
  stikiTokenRequestWantsRefresh,
} from "./stiki-signin.mjs";

const CODE = "a".repeat(64);
const HOUR = 60 * 60_000;

function jwt(claims) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256", typ: "JWT" })}.${part(claims)}.c2lnbmF0dXJl`;
}

/** A Stiki-shaped token response, valid for `hours` from `now`. */
function tokens(now, { hours = 24, durable = "durable-session-0001", claims = {} } = {}) {
  const exp = Math.floor((now + hours * HOUR) / 1000);
  return {
    access_token: jwt({ sub: "user-1", name: "Mike Smith", email: "mike@moveen.example", org_id: "org-1", exp, ...claims }),
    token_type: "Bearer",
    expires_in: hours * 3600,
    durable_session: durable,
  };
}

const json = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });

/** A controller over an in-memory credential document and a scripted Stiki. */
function harness({ routes = {}, canStore = true } = {}) {
  let clock = 1_800_000_000_000;
  let credentials = { otherSecret: "kept" };
  const opened = [];
  const calls = [];
  const logs = [];
  const timers = [];
  const fetch = vi.fn(async (url, init) => {
    const path = new URL(url).pathname;
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path, body, headers: init.headers });
    const route = routes[path];
    if (!route) throw new Error(`unexpected ${path}`);
    return route(body, clock, init);
  });
  const signIn = createStikiSignIn({
    fetch,
    openExternal: async (url) => { opened.push(url); },
    readCredentials: () => credentials,
    updateCredentials: async (derive) => { credentials = derive(structuredClone(credentials)); },
    canStore: async () => canStore,
    now: () => clock,
    setTimer: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer; },
    clearTimer: (timer) => { timer.cleared = true; },
    log: (line) => logs.push(line),
  });
  const challengeOf = () => new URL(opened.at(-1)).searchParams.get("app_challenge");
  return {
    signIn,
    fetch,
    opened,
    calls,
    logs,
    timers,
    challengeOf,
    credentials: () => credentials,
    advance: (ms) => { clock += ms; },
    now: () => clock,
  };
}

describe("stikiCallbackFromDeepLink", () => {
  it("accepts Stiki's code and error redirects", () => {
    expect(stikiCallbackFromDeepLink(`chibi://auth/callback?code=${CODE}&platform=atomic`)).toEqual({ code: CODE });
    expect(stikiCallbackFromDeepLink(`chibi://auth/callback?code=${CODE}`)).toEqual({ code: CODE });
    expect(stikiCallbackFromDeepLink("chibi://auth/callback?error=unverified_identity")).toEqual({ error: "unverifiedIdentity" });
    expect(stikiCallbackFromDeepLink("chibi://auth/callback?error=Some%20provider%20text")).toEqual({ error: "failed" });
    expect(stikiCallbackFromCommandLine(["Atomic.exe", "--flag", `chibi://auth/callback?code=${CODE}`])).toEqual({ code: CODE });
  });

  it("refuses anything that is not exactly that link", () => {
    for (const link of [
      `https://auth.example.invalid/auth/callback?code=${CODE}`,
      `chibi://evil/callback?code=${CODE}`,
      `chibi://auth/callback/extra?code=${CODE}`,
      `chibi://auth/other?code=${CODE}`,
      `chibi://user:pw@auth/callback?code=${CODE}`,
      `chibi://auth:1234/callback?code=${CODE}`,
      `chibi://auth/callback?code=${CODE}#frag`,
      `chibi://auth/callback?code=${CODE}&token=stolen`,
      `chibi://auth/callback?code=${CODE}&code=${CODE}`,
      `chibi://auth/callback?code=${CODE}&error=x`,
      `chibi://auth/callback?code=${CODE}&platform=mochii`,
      "chibi://auth/callback?code=short",
      `chibi://auth/callback?code=${"a".repeat(31)}!`,
      "chibi://auth/callback",
      "chibi://auth/callback?error=",
      `chibi://join/${"A".repeat(43)}`,
      "not a url",
    ]) {
      expect(stikiCallbackFromDeepLink(link), link).toBeNull();
    }
    expect(stikiCallbackFromCommandLine(["--flag"])).toBeNull();
  });

  it("names Stiki's errors and nothing else", () => {
    expect(stikiErrorCode("membership_archived")).toBe("membershipArchived");
    expect(stikiErrorCode("invalid_or_expired_code")).toBe("expired");
    expect(stikiErrorCode("constructor")).toBe("failed");
    expect(stikiErrorCode("__proto__")).toBe("failed");
  });
});

describe("PKCE", () => {
  it("makes a 32-byte base64url verifier and its S256 challenge", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
    expect(createPkcePair().verifier).not.toBe(verifier);
  });

  it("builds Stiki's native sign-in URL", () => {
    const url = new URL(stikiSignInUrl("microsoft", "CHALLENGE"));
    expect(url.origin + url.pathname).toBe("https://auth.example.invalid/auth/microsoft");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      native: "1",
      platform: "atomic",
      return_url: "chibi://auth/callback",
      app_challenge: "CHALLENGE",
    });
    expect(url.search).toContain("return_url=chibi%3A%2F%2Fauth%2Fcallback");
    expect(() => stikiSignInUrl("apple", "x")).toThrow();
  });
});

describe("the sign-in", () => {
  const exchangeOk = (overrides) => (body, now) => json(200, tokens(now, overrides));

  it("exchanges the code with the verifier it started with, and stores only under stikiSession", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk(), "/api/me": () => json(200, { org: { name: "Moveen Business Solutions" } }) } });
    expect(h.signIn.state().status).toBe("signedOut");
    await h.signIn.begin("google");
    expect(h.signIn.state()).toMatchObject({ status: "waiting", provider: "google" });
    expect(new URL(h.opened[0]).pathname).toBe("/auth/google");

    expect(await h.signIn.handleCallback({ code: CODE })).toBe(true);
    const exchange = h.calls.find((call) => call.path === "/auth/native/exchange");
    expect(exchange.body.code).toBe(CODE);
    expect(exchange.body.redirect_uri).toBe("chibi://auth/callback");
    expect(createHash("sha256").update(exchange.body.code_verifier).digest("base64url")).toBe(h.challengeOf());

    const me = h.calls.find((call) => call.path === "/api/me");
    expect(me.headers.authorization).toMatch(/^Bearer /);
    expect(h.signIn.state()).toEqual({ status: "signedIn", name: "Mike Smith", orgName: "Moveen Business Solutions", provider: "google", error: null });

    const document = h.credentials();
    expect(Object.keys(document).sort()).toEqual(["otherSecret", STIKI_SESSION_CREDENTIAL_KEY].sort());
    expect(document.otherSecret).toBe("kept");
    expect(document[STIKI_SESSION_CREDENTIAL_KEY].durableSession).toBe("durable-session-0001");
  });

  it("prefers the token's org_name and shows null when there is neither", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk({ claims: { org_name: "Chibitek" } }) } });
    await h.signIn.begin("microsoft");
    await h.signIn.handleCallback({ code: CODE });
    expect(h.signIn.state().orgName).toBe("Chibitek");
    expect(h.calls.some((call) => call.path === "/api/me")).toBe(false);

    const none = harness({ routes: { "/auth/native/exchange": exchangeOk(), "/api/me": () => json(401, { error: "x" }) } });
    await none.signIn.begin("google");
    await none.signIn.handleCallback({ code: CODE });
    expect(none.signIn.state()).toMatchObject({ status: "signedIn", orgName: null });
  });

  it("ignores a callback no sign-in is waiting for", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk() } });
    expect(await h.signIn.handleCallback({ code: CODE })).toBe(false);
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.signIn.state().status).toBe("signedOut");
  });

  it("uses the verifier once: a replayed callback is ignored", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk() } });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    expect(await h.signIn.handleCallback({ code: CODE })).toBe(false);
    expect(h.calls.filter((call) => call.path === "/auth/native/exchange")).toHaveLength(1);
  });

  it("lets a waiting sign-in expire after ten minutes", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk() } });
    await h.signIn.begin("google");
    h.advance(STIKI_PENDING_TTL_MS + 1);
    expect(h.signIn.state().status).toBe("signedOut");

    const late = harness({ routes: { "/auth/native/exchange": exchangeOk() } });
    await late.signIn.begin("google");
    late.advance(STIKI_PENDING_TTL_MS + 1);
    // state() was not read in between, so the expired entry is still held:
    // the callback is consumed and refused without an exchange.
    expect(await late.signIn.handleCallback({ code: CODE })).toBe(true);
    expect(late.fetch).not.toHaveBeenCalled();
    expect(late.signIn.state()).toMatchObject({ status: "signedOut", error: "expired" });
  });

  it("a second Sign in replaces the first verifier", async () => {
    const h = harness({ routes: { "/auth/native/exchange": exchangeOk() } });
    await h.signIn.begin("google");
    const first = h.challengeOf();
    await h.signIn.begin("microsoft");
    expect(h.challengeOf()).not.toBe(first);
    await h.signIn.handleCallback({ code: CODE });
    const verifier = h.calls[0].body.code_verifier;
    expect(createHash("sha256").update(verifier).digest("base64url")).toBe(h.challengeOf());
    expect(h.signIn.state().provider).toBe("microsoft");
  });

  it.each([
    [400, "invalid_or_expired_code", "expired"],
    [403, "unverified_identity", "unverifiedIdentity"],
    [403, "membership_archived", "membershipArchived"],
    [401, "user_not_found", "failed"],
    [500, undefined, "failed"],
  ])("maps an exchange %i %s to %s and stays signed out", async (status, code, expected) => {
    const h = harness({ routes: { "/auth/native/exchange": () => json(status, code ? { error: code } : null) } });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    expect(h.signIn.state()).toMatchObject({ status: "signedOut", error: expected });
    expect(h.credentials()[STIKI_SESSION_CREDENTIAL_KEY]).toBeUndefined();
  });

  it("shows a browser-side error and a network failure plainly", async () => {
    const h = harness({ routes: {} });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ error: "unverifiedIdentity" });
    expect(h.signIn.state()).toMatchObject({ status: "signedOut", error: "unverifiedIdentity" });

    const offline = harness({ routes: { "/auth/native/exchange": () => { throw new Error("ECONNRESET"); } } });
    await offline.signIn.begin("google");
    await offline.signIn.handleCallback({ code: CODE });
    expect(offline.signIn.state()).toMatchObject({ status: "signedOut", error: "network" });
  });

  it("refuses to start when the secure store cannot hold a session", async () => {
    const h = harness({ canStore: false });
    await h.signIn.begin("google");
    expect(h.opened).toHaveLength(0);
    expect(h.signIn.state()).toMatchObject({ status: "signedOut", error: "storeUnavailable" });
  });

  it("refreshes before expiry and stores the rotated durable session", async () => {
    let n = 0;
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/refresh": (body, now) => json(200, tokens(now, { durable: `rotated-session-${String(++n).padStart(4, "0")}`, claims: { org_name: "Moveen" } })),
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    const first = h.credentials()[STIKI_SESSION_CREDENTIAL_KEY];
    // The refresh timer is due ten minutes before expiry.
    expect(h.timers.at(-1).ms).toBe(24 * HOUR - 10 * 60_000);

    expect(await h.signIn.accessToken()).toBe(first.accessToken);
    expect(h.calls.some((call) => call.path === "/auth/native/refresh")).toBe(false);

    h.advance(24 * HOUR - 5 * 60_000);
    const fresh = await h.signIn.accessToken();
    const afterFirst = h.credentials()[STIKI_SESSION_CREDENTIAL_KEY];
    expect(afterFirst.durableSession).toBe("rotated-session-0001");
    expect(fresh).toBe(afterFirst.accessToken);
    expect(fresh).not.toBe(first.accessToken);
    expect(stikiIdentityFromToken(fresh).expiresAt).toBeGreaterThan(h.now() + 23 * HOUR);

    h.advance(24 * HOUR - 5 * 60_000);
    await h.signIn.accessToken();
    // Each refresh presents the durable session the one before it returned.
    expect(h.calls.filter((call) => call.path === "/auth/native/refresh").map((call) => call.body.durable_session))
      .toEqual(["durable-session-0001", "rotated-session-0001"]);
    expect(h.credentials()[STIKI_SESSION_CREDENTIAL_KEY].durableSession).toBe("rotated-session-0002");
  });

  it("refreshes a token a server refused right away, at most once a minute", async () => {
    let n = 0;
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/refresh": (body, now) => json(200, tokens(now, { durable: `rotated-session-${String(++n).padStart(4, "0")}`, claims: { org_name: "Moveen", jti: `t${n}` } })),
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    const first = await h.signIn.accessToken();
    // Hours before expiry, a refusal still refreshes now.
    const fresh = await h.signIn.refreshNow();
    expect(fresh).not.toBe(first);
    expect(h.calls.filter((call) => call.path === "/auth/native/refresh")).toHaveLength(1);
    // A burst of refusals does not hammer Stiki.
    expect(await h.signIn.refreshNow()).toBe(fresh);
    expect(h.calls.filter((call) => call.path === "/auth/native/refresh")).toHaveLength(1);
    h.advance(61_000);
    expect(await h.signIn.refreshNow()).not.toBe(fresh);
    expect(h.calls.filter((call) => call.path === "/auth/native/refresh")).toHaveLength(2);
  });

  it("signs out locally when Stiki ends the session", async () => {
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/refresh": () => json(401, { error: "invalid_or_expired_session" }),
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    h.advance(24 * HOUR - 5 * 60_000);
    expect(await h.signIn.accessToken()).toBeNull();
    expect(h.signIn.state()).toMatchObject({ status: "signedOut", error: "sessionEnded" });
    expect(h.credentials()).toEqual({ otherSecret: "kept" });
  });

  it("keeps the current token through a refresh that cannot reach Stiki", async () => {
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/refresh": () => { throw new Error("offline"); },
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    const token = h.credentials()[STIKI_SESSION_CREDENTIAL_KEY].accessToken;
    h.advance(24 * HOUR - 5 * 60_000);
    expect(await h.signIn.accessToken()).toBe(token);
    expect(h.signIn.state().status).toBe("signedIn");
    expect(h.timers.at(-1).ms).toBe(60_000);
  });

  it("signs out: clears the session first, then revokes the durable session", async () => {
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/logout": () => json(200, { ok: true }),
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    const state = await h.signIn.signOut();
    expect(state).toEqual({ status: "signedOut", provider: null, error: null });
    expect(h.credentials()).toEqual({ otherSecret: "kept" });
    expect(h.calls.at(-1)).toMatchObject({ path: "/auth/native/logout", body: { durable_session: "durable-session-0001" } });
    expect(await h.signIn.accessToken()).toBeNull();
    expect(h.signIn.serverSession()).toBeNull();
  });

  it("still clears locally when the sign-out request fails", async () => {
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/logout": () => { throw new Error("offline"); },
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    await h.signIn.signOut();
    expect(h.credentials()).toEqual({ otherSecret: "kept" });
  });

  it("never puts a token in what Settings sees or in a log line", async () => {
    const h = harness({
      routes: {
        "/auth/native/exchange": exchangeOk({ claims: { org_name: "Moveen" } }),
        "/auth/native/refresh": () => json(500, null),
        "/auth/native/logout": () => json(200, { ok: true }),
      },
    });
    await h.signIn.begin("google");
    await h.signIn.handleCallback({ code: CODE });
    const { accessToken, durableSession } = h.credentials()[STIKI_SESSION_CREDENTIAL_KEY];
    h.advance(24 * HOUR - 5 * 60_000);
    await h.signIn.accessToken();
    const seen = JSON.stringify([h.signIn.state(), h.logs, h.opened]);
    for (const secret of [accessToken, durableSession, CODE, h.calls[0].body.code_verifier]) {
      expect(seen).not.toContain(secret);
    }
  });
});

describe("the private server messages", () => {
  it("carries the session to the server and decodes only well-formed token requests", () => {
    expect(stikiSessionMessage(null)).toEqual({ type: "openmausbot:stiki-session", session: null });
    expect(stikiSessionMessage(null, "r1")).toEqual({ type: "openmausbot:stiki-session", requestId: "r1", session: null });
    expect(decodeStikiTokenRequest({ data: { type: "openmausbot:stiki-token-request", requestId: "abc-1" } })).toBe("abc-1");
    expect(decodeStikiTokenRequest({ type: "openmausbot:stiki-token-request", requestId: "bad id!" })).toBeNull();
    expect(decodeStikiTokenRequest({ type: "other", requestId: "abc" })).toBeNull();
    expect(stikiTokenRequestWantsRefresh({ data: { type: "openmausbot:stiki-token-request", requestId: "abc-1", refresh: true } })).toBe(true);
    expect(stikiTokenRequestWantsRefresh({ type: "openmausbot:stiki-token-request", requestId: "abc-1" })).toBe(false);
    expect(stikiTokenRequestWantsRefresh({ type: "openmausbot:stiki-token-request", requestId: "abc-1", refresh: "yes" })).toBe(false);
  });
});
