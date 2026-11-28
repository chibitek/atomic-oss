// Sign in with Chibitek (Stiki), Mochii task 7649ec2b.
//
// Atomic is a native public client of auth.example.invalid. The flow:
//
//   1. begin(): a fresh PKCE pair; the system browser opens
//      /auth/<provider>?native=1&platform=atomic&return_url=chibi://auth/callback
//      &app_challenge=<S256>. The verifier stays in this process's memory.
//   2. Stiki redirects to chibi://auth/callback?code=... (or ?error=...).
//      handleCallback() accepts it only while a sign-in this process started
//      is waiting, and only once.
//   3. POST /auth/native/exchange turns the code into a 24h access token and
//      a durable session.
//   4. POST /auth/native/refresh renews the access token before it expires;
//      the durable session rotates on every refresh.
//   5. signOut() clears local state and revokes the durable session.
//
// Both tokens live only in credentials.bin (safeStorage), under one
// `stikiSession` key, written through the shared serialized credential
// writer. This module is the only place that refreshes them; the embedded
// server asks it for a current access token over the private utility-process
// port (server/stiki-desktop-session.ts). Nothing here logs a token.
import { createHash, randomBytes as nodeRandomBytes } from "node:crypto";

export const STIKI_ORIGIN = "https://auth.example.invalid";
export const STIKI_REDIRECT_URI = "chibi://auth/callback";
export const STIKI_PROVIDERS = ["google", "microsoft"];
export const STIKI_SESSION_CREDENTIAL_KEY = "stikiSession";

/** How long a started sign-in waits for the browser to come back. */
export const STIKI_PENDING_TTL_MS = 10 * 60_000;
/** Refresh once the access token has less than this left. */
export const STIKI_REFRESH_EARLY_MS = 10 * 60_000;
/** A token with less than this left is not handed out. */
const MIN_VALID_MS = 60_000;
/** A server-refused token is refreshed at most once per this long. */
export const STIKI_FORCED_REFRESH_MIN_MS = 60_000;
const RETRY_MS = 60_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const REQUEST_TIMEOUT_MS = 15_000;

const CODE = /^[A-Za-z0-9_-]{32,256}$/;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const OPAQUE = /^[A-Za-z0-9._~+/=-]{16,4096}$/;
const CALLBACK_PARAMS = new Set(["code", "error", "platform"]);

/** Errors Stiki names, as the codes the Settings row explains. Anything else
 * (a provider's own error text) is "failed". */
const STIKI_ERRORS = {
  unverified_identity: "unverifiedIdentity",
  membership_archived: "membershipArchived",
  not_invited: "notInvited",
  invalid_or_expired_code: "expired",
  access_denied: "cancelled",
};

export function stikiErrorCode(raw) {
  return Object.hasOwn(STIKI_ERRORS, raw) ? STIKI_ERRORS[raw] : "failed";
}

/** The sign-in result a chibi://auth/callback link carries: { code } or
 * { error }, or null when the value is not exactly that link. */
export function stikiCallbackFromDeepLink(rawValue) {
  let link;
  try {
    link = new URL(String(rawValue));
  } catch {
    return null;
  }
  if (link.protocol !== "chibi:" || link.hostname !== "auth" || link.pathname !== "/callback") return null;
  if (link.username || link.password || link.port || link.hash) return null;
  const keys = [...link.searchParams.keys()];
  if (keys.some((key) => !CALLBACK_PARAMS.has(key)) || new Set(keys).size !== keys.length) return null;
  const platform = link.searchParams.get("platform");
  if (platform !== null && platform !== "atomic") return null;
  const code = link.searchParams.get("code");
  const error = link.searchParams.get("error");
  if ((code === null) === (error === null)) return null;
  if (code !== null) return CODE.test(code) ? { code } : null;
  if (!error || error.length > 500) return null;
  return { error: stikiErrorCode(error) };
}

export function stikiCallbackFromCommandLine(argv) {
  for (const value of argv ?? []) {
    const parsed = stikiCallbackFromDeepLink(value);
    if (parsed) return parsed;
  }
  return null;
}

/** RFC 7636 S256: a 32-byte random verifier and base64url(sha256(verifier)). */
export function createPkcePair(randomBytes = nodeRandomBytes) {
  const verifier = Buffer.from(randomBytes(32)).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

export function stikiSignInUrl(provider, challenge, origin = STIKI_ORIGIN) {
  if (!STIKI_PROVIDERS.includes(provider)) throw new Error("Unknown sign-in provider");
  const url = new URL(`/auth/${provider}`, origin);
  url.searchParams.set("native", "1");
  url.searchParams.set("platform", "atomic");
  url.searchParams.set("return_url", STIKI_REDIRECT_URI);
  url.searchParams.set("app_challenge", challenge);
  return url.toString();
}

const text = (value, max) => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

/** Who the token names. Read for display only: the rooms backend verifies
 * the token itself, and Atomic decides nothing from these claims. */
export function stikiIdentityFromToken(token) {
  if (typeof token !== "string" || token.length > 16384 || !JWT.test(token)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return null;
  const userId = text(claims.sub, 200);
  if (!userId || !Number.isFinite(claims.exp)) return null;
  return {
    userId,
    name: text(claims.name, 200) ?? text(claims.email, 320) ?? "",
    orgId: text(claims.org_id, 200),
    orgName: text(claims.org_name, 200),
    expiresAt: Math.floor(claims.exp * 1000),
  };
}

/** The stored session, or null when it is missing or not well formed. */
export function sanitizeStikiSession(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (!stikiIdentityFromToken(raw.accessToken)) return null;
  if (raw.durableSession !== null && (typeof raw.durableSession !== "string" || !OPAQUE.test(raw.durableSession))) return null;
  if (!Number.isSafeInteger(raw.expiresAt) || raw.expiresAt <= 0) return null;
  if (!STIKI_PROVIDERS.includes(raw.provider)) return null;
  if (raw.orgName !== null && !text(raw.orgName, 200)) return null;
  return {
    accessToken: raw.accessToken,
    durableSession: raw.durableSession,
    expiresAt: raw.expiresAt,
    provider: raw.provider,
    orgName: raw.orgName,
  };
}

/** The credential document with the session replaced; null removes it.
 * Every other key is carried over untouched. */
export function withStikiSession(credentials, session) {
  const next = { ...credentials };
  if (session) next[STIKI_SESSION_CREDENTIAL_KEY] = session;
  else delete next[STIKI_SESSION_CREDENTIAL_KEY];
  return next;
}

/** A token response from /exchange or /refresh, or null. */
function tokenResponse(body, now) {
  if (!body || typeof body !== "object") return null;
  const identity = stikiIdentityFromToken(body.access_token);
  if (!identity) return null;
  if (typeof body.token_type !== "string" || body.token_type.toLowerCase() !== "bearer") return null;
  const durable = body.durable_session ?? null;
  if (durable !== null && (typeof durable !== "string" || !OPAQUE.test(durable))) return null;
  const lifetime = Number.isFinite(body.expires_in) && body.expires_in > 0 ? now + body.expires_in * 1000 : identity.expiresAt;
  return { accessToken: body.access_token, durableSession: durable, expiresAt: Math.min(identity.expiresAt, lifetime), identity };
}

class NetworkError extends Error {}
class StoreError extends Error {}

/** The sign-in for this computer. Every dependency is injected so the state
 * machine runs under test without Electron or the network. */
export function createStikiSignIn({
  fetch,
  openExternal,
  readCredentials,
  updateCredentials,
  canStore = async () => true,
  now = Date.now,
  randomBytes = nodeRandomBytes,
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (handle) => clearTimeout(handle),
  log = () => {},
  origin = STIKI_ORIGIN,
}) {
  let pending = null; // { verifier, provider, expiresAt }: memory only, single use
  let finishing = false;
  let error = null;
  let refreshing = null;
  let timer = null;
  let retryAt = 0;
  let generation = 0; // bumps on every sign-in and sign-out
  let forcedAt = Number.NEGATIVE_INFINITY; // last refresh a refused token asked for
  const listeners = new Set();

  const stored = () => sanitizeStikiSession(readCredentials()?.[STIKI_SESSION_CREDENTIAL_KEY]);

  async function request(method, path, { body, bearer } = {}) {
    let response;
    try {
      response = await fetch(new URL(path, origin).toString(), {
        method,
        headers: {
          accept: "application/json",
          ...(body ? { "content-type": "application/json" } : {}),
          ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      throw new NetworkError("Chibitek could not be reached");
    }
    let json = null;
    try {
      json = await response.json();
    } catch {}
    return { status: response.status, ok: response.ok, body: json };
  }

  async function save(session) {
    try {
      await updateCredentials((credentials) => withStikiSession(credentials, session));
    } catch {
      throw new StoreError("The Chibitek sign-in could not be saved");
    }
  }

  /** Org name: the token's claim, else Stiki's /api/me, else the last known. */
  async function orgNameFor(token, identity, previous) {
    if (identity.orgName) return identity.orgName;
    try {
      const me = await request("GET", "/api/me", { bearer: token });
      const name = me.ok ? text(me.body?.org?.name, 200) : null;
      if (name) return name;
    } catch {}
    return previous ?? null;
  }

  function emit() {
    schedule();
    for (const listener of listeners) {
      try {
        listener();
      } catch {}
    }
  }

  function schedule() {
    if (timer !== null) clearTimer(timer);
    timer = null;
    const session = stored();
    if (!session?.durableSession) return;
    const due = Math.max(retryAt, session.expiresAt - STIKI_REFRESH_EARLY_MS);
    const delay = Math.min(MAX_TIMER_MS, Math.max(30_000, due - now()));
    timer = setTimer(() => {
      timer = null;
      void refresh();
    }, delay);
    timer?.unref?.();
  }

  async function revoke(durableSession) {
    if (!durableSession) return;
    try {
      await request("POST", "/auth/native/logout", { body: { durable_session: durableSession } });
    } catch {
      log("Chibitek sign-out could not reach auth.example.invalid; the local sign-in is cleared");
    }
  }

  async function clearLocally(reason) {
    generation++;
    try {
      await save(null);
    } catch {
      log("the expired Chibitek sign-in could not be removed from the credential store");
    }
    error = reason;
    emit();
  }

  function refresh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const session = stored();
      if (!session?.durableSession) return;
      const started = generation;
      let result;
      try {
        result = await request("POST", "/auth/native/refresh", { body: { durable_session: session.durableSession } });
      } catch {
        retryAt = now() + RETRY_MS;
        log("Chibitek sign-in refresh could not reach auth.example.invalid; will retry");
        schedule();
        return;
      }
      if (started !== generation) return;
      if (result.status === 401) {
        log("Chibitek ended this sign-in; signed out");
        await clearLocally("sessionEnded");
        return;
      }
      const tokens = result.ok ? tokenResponse(result.body, now()) : null;
      if (!tokens) {
        retryAt = now() + RETRY_MS;
        log(`Chibitek sign-in refresh failed (HTTP ${result.status}); will retry`);
        schedule();
        return;
      }
      const orgName = await orgNameFor(tokens.accessToken, tokens.identity, session.orgName);
      if (started !== generation) {
        // Signed out while the refresh was in flight: drop what it minted.
        await revoke(tokens.durableSession);
        return;
      }
      try {
        await save({ accessToken: tokens.accessToken, durableSession: tokens.durableSession, expiresAt: tokens.expiresAt, provider: session.provider, orgName });
      } catch {
        // The old durable session is already rotated away; the next refresh
        // will be refused and sign this computer out.
        log("the refreshed Chibitek sign-in could not be saved");
      }
      retryAt = 0;
      emit();
    })().finally(() => {
      refreshing = null;
    });
    return refreshing;
  }

  async function exchange(code, verifier, provider) {
    const started = ++generation;
    const result = await request("POST", "/auth/native/exchange", {
      body: { code, code_verifier: verifier, redirect_uri: STIKI_REDIRECT_URI },
    });
    if (!result.ok) {
      const reason = typeof result.body?.error === "string" ? result.body.error : "";
      log(`Chibitek sign-in was refused (HTTP ${result.status}${reason ? `, ${stikiErrorCode(reason)}` : ""})`);
      return stikiErrorCode(reason);
    }
    const tokens = tokenResponse(result.body, now());
    if (!tokens) {
      log("Chibitek sign-in returned an unexpected response");
      return "failed";
    }
    const orgName = await orgNameFor(tokens.accessToken, tokens.identity, null);
    if (started !== generation) {
      await revoke(tokens.durableSession);
      return null;
    }
    const previous = stored();
    await save({ accessToken: tokens.accessToken, durableSession: tokens.durableSession, expiresAt: tokens.expiresAt, provider, orgName });
    retryAt = 0;
    if (previous?.durableSession && previous.durableSession !== tokens.durableSession) void revoke(previous.durableSession);
    return null;
  }

  function signedInIdentity() {
    const session = stored();
    const identity = session ? stikiIdentityFromToken(session.accessToken) : null;
    return session && identity ? { session, identity } : null;
  }

  return {
    /** What Settings shows. Never carries a token. */
    state() {
      const current = signedInIdentity();
      if (pending && pending.expiresAt <= now()) pending = null;
      const base = { error };
      if (finishing) return { ...base, status: "finishing", provider: null };
      if (pending) return { ...base, status: "waiting", provider: pending.provider };
      if (current) {
        return {
          ...base,
          status: "signedIn",
          name: current.identity.name,
          orgName: current.identity.orgName ?? current.session.orgName,
          provider: current.session.provider,
        };
      }
      return { ...base, status: "signedOut", provider: null };
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    /** Restore the stored sign-in at launch and schedule its refresh. */
    start() {
      const session = stored();
      if (session?.durableSession && session.expiresAt - now() <= STIKI_REFRESH_EARLY_MS) void refresh();
      else schedule();
    },

    async begin(provider) {
      if (!STIKI_PROVIDERS.includes(provider)) throw new Error("Unknown sign-in provider");
      if (!(await canStore())) {
        error = "storeUnavailable";
        emit();
        return this.state();
      }
      const pair = createPkcePair(randomBytes);
      pending = { verifier: pair.verifier, provider, expiresAt: now() + STIKI_PENDING_TTL_MS };
      error = null;
      emit();
      try {
        await openExternal(stikiSignInUrl(provider, pair.challenge, origin));
      } catch {
        pending = null;
        error = "failed";
        emit();
      }
      return this.state();
    },

    cancel() {
      pending = null;
      emit();
      return this.state();
    },

    /** A parsed chibi://auth/callback. Returns false when no sign-in from
     * this process was waiting for it (the link is then ignored). */
    async handleCallback(callback) {
      if (!callback || !pending) {
        log("ignored a Chibitek sign-in link: no sign-in is waiting");
        return false;
      }
      const { verifier, provider, expiresAt } = pending;
      pending = null;
      if (expiresAt <= now()) {
        error = "expired";
        emit();
        return true;
      }
      if (callback.error) {
        error = callback.error;
        log(`Chibitek sign-in did not finish (${callback.error})`);
        emit();
        return true;
      }
      finishing = true;
      error = null;
      emit();
      try {
        error = await exchange(callback.code, verifier, provider);
      } catch (cause) {
        error = cause instanceof StoreError ? "storeUnavailable" : cause instanceof NetworkError ? "network" : "failed";
        log(`Chibitek sign-in did not finish (${error})`);
      } finally {
        finishing = false;
      }
      emit();
      return true;
    },

    /** A current access token, refreshed first when it is close to expiry;
     * null when signed out or when no valid token can be had. */
    async accessToken() {
      let session = stored();
      if (!session) return null;
      if (session.expiresAt - now() <= STIKI_REFRESH_EARLY_MS && session.durableSession) {
        await refresh();
        session = stored();
        if (!session) return null;
      }
      if (session.expiresAt - now() > MIN_VALID_MS) return session.accessToken;
      if (!session.durableSession) await clearLocally("sessionEnded");
      return null;
    },

    /** A server refused the current token (Nexus or Mochii answered 401):
     * refresh it now instead of waiting for expiry, at most once a minute,
     * then answer like accessToken(). */
    async refreshNow() {
      const session = stored();
      if (!session) return null;
      if (session.durableSession && now() - forcedAt >= STIKI_FORCED_REFRESH_MIN_MS) {
        forcedAt = now();
        await refresh();
      }
      return this.accessToken();
    },

    /** What the embedded server is given: the token and who it names. */
    serverSession() {
      const current = signedInIdentity();
      if (!current) return null;
      return {
        accessToken: current.session.accessToken,
        expiresAt: current.session.expiresAt,
        userId: current.identity.userId,
        name: current.identity.name,
        orgId: current.identity.orgId,
        orgName: current.identity.orgName ?? current.session.orgName,
      };
    },

    async signOut() {
      pending = null;
      const session = stored();
      generation++;
      try {
        await save(null);
      } catch {
        error = "storeUnavailable";
        emit();
        return this.state();
      }
      error = null;
      emit();
      await revoke(session?.durableSession ?? null);
      return this.state();
    },

    dispose() {
      if (timer !== null) clearTimer(timer);
      timer = null;
      listeners.clear();
    },
  };
}

// The private utility-process messages (server/stiki-desktop-session.ts).
const REQUEST_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** The server asks for a current token: its requestId, or null. */
export function decodeStikiTokenRequest(rawMessage) {
  const message = rawMessage?.data ?? rawMessage;
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  if (message.type !== "openmausbot:stiki-token-request") return null;
  return typeof message.requestId === "string" && REQUEST_ID.test(message.requestId) ? message.requestId : null;
}

/** Did the server's token request ask for a refresh now (a refused token)? */
export function stikiTokenRequestWantsRefresh(rawMessage) {
  const message = rawMessage?.data ?? rawMessage;
  return Boolean(message && typeof message === "object" && message.refresh === true);
}

export function stikiSessionMessage(session, requestId) {
  return { type: "openmausbot:stiki-session", ...(requestId ? { requestId } : {}), session: session ?? null };
}
