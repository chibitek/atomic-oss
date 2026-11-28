// Atomic's own Google/Microsoft sign-in: PKCE, the single-use loopback
// callback, id_token checks, refresh-token rotation, and that no token ever
// reaches a status response, the vault's plaintext, or the console.
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { OAUTH_PROVIDERS } from "../shared/oauth-providers.ts";
import {
  DesktopAccountVault,
  FileAccountVault,
  UnavailableAccountVault,
  parseStoredAccounts,
  takeAccountsFromEnvironment,
  type OAuthAccountVault,
  type StoredOAuthAccounts,
} from "./oauth-account-vault.ts";
import {
  OAuthAccounts,
  ReauthRequiredError,
  buildAuthorizationUrl,
  identityFromIdToken,
  judgeCallback,
  missingFamilies,
  pkceChallenge,
  requestedScopes,
  takeOAuthClients,
  tokenEndpoint,
} from "./oauth-accounts.ts";

const GOOGLE_CLIENT = { clientId: "google-client.apps.googleusercontent.com", clientSecret: "desktop-secret" };
const MS_CLIENT = { clientId: "11111111-2222-3333-4444-555555555555" };
const TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
const OID = "00000000-0000-0000-66f3-3332eca7ea81";

function jwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "RS256", kid: "k" })}.${part(claims)}.c2lnbmF0dXJl`;
}

const googleClaims = (nonce: string, overrides: Record<string, unknown> = {}) => ({
  iss: "https://accounts.google.com",
  aud: GOOGLE_CLIENT.clientId,
  exp: Math.floor(Date.now() / 1000) + 3600,
  sub: "110169484474386276334",
  email: "Person@Example.com",
  email_verified: true,
  name: "Pat Person",
  nonce,
  ...overrides,
});

const microsoftClaims = (nonce: string, overrides: Record<string, unknown> = {}) => ({
  iss: `https://login.microsoftonline.com/${TENANT}/v2.0`,
  aud: MS_CLIENT.clientId,
  exp: Math.floor(Date.now() / 1000) + 3600,
  tid: TENANT,
  oid: OID,
  preferred_username: "pat@outlook.com",
  name: "Pat Person",
  nonce,
  ...overrides,
});

class MemoryVault implements OAuthAccountVault {
  readonly kind = "file" as const;
  data: StoredOAuthAccounts;
  saves: StoredOAuthAccounts[] = [];
  constructor(data: StoredOAuthAccounts = {}) {
    this.data = data;
  }
  load() {
    return structuredClone(this.data);
  }
  async save(accounts: StoredOAuthAccounts) {
    this.saves.push(structuredClone(accounts));
    this.data = structuredClone(accounts);
  }
}

type TokenReply = { status?: number; body: Record<string, unknown> };
function tokenStub(reply: (form: URLSearchParams, url: string) => TokenReply) {
  const calls: Array<{ url: string; form: URLSearchParams }> = [];
  const stub = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const form = new URLSearchParams(String(init?.body ?? ""));
    calls.push({ url, form });
    const answer = reply(form, url);
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { stub, calls };
}

const managers: OAuthAccounts[] = [];
afterEach(() => {
  for (const manager of managers.splice(0)) manager.close();
  vi.restoreAllMocks();
});

function manager(options: ConstructorParameters<typeof OAuthAccounts>[0]) {
  const created = new OAuthAccounts(options);
  managers.push(created);
  return created;
}

describe("PKCE and the authorization URL", () => {
  it("derives the RFC 7636 S256 challenge", () => {
    expect(pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });

  it("asks Google for offline access with PKCE, state and nonce", () => {
    const url = new URL(buildAuthorizationUrl({ provider: "google", clientId: "cid", redirectUri: "http://127.0.0.1:5555", state: "st", codeChallenge: "ch", nonce: "no" }));
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "cid", response_type: "code", redirect_uri: "http://127.0.0.1:5555", state: "st", nonce: "no",
      code_challenge: "ch", code_challenge_method: "S256", access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true",
    });
    expect(url.searchParams.get("scope")?.split(" ")).toEqual([...OAUTH_PROVIDERS.google.scopes]);
  });

  it("signs in to Google with identity scopes only", () => {
    const url = new URL(buildAuthorizationUrl({ provider: "google", clientId: "cid", redirectUri: "http://127.0.0.1:5555", state: "st", codeChallenge: "ch", nonce: "no" }));
    expect(url.searchParams.get("scope")).toBe("openid email profile");
  });

  it("adds only the scopes of the families turned on, with the account as a hint", () => {
    const url = new URL(buildAuthorizationUrl({
      provider: "google", clientId: "cid", redirectUri: "http://127.0.0.1:5555", state: "st", codeChallenge: "ch", nonce: "no",
      families: ["calendar"], loginHint: "pat@example.com",
    }));
    expect(url.searchParams.get("scope")).toBe("openid email profile https://www.googleapis.com/auth/calendar.events");
    expect(url.searchParams.get("include_granted_scopes")).toBe("true");
    expect(url.searchParams.get("login_hint")).toBe("pat@example.com");
    expect(url.searchParams.get("prompt")).toBe("consent");
  });

  it("maps each Google family to its narrowest scope and never asks for gmail.modify", () => {
    expect(requestedScopes("google", ["gmail"])).toContain("https://www.googleapis.com/auth/gmail.readonly");
    expect(requestedScopes("google", ["gmailSend"])).toContain("https://www.googleapis.com/auth/gmail.compose");
    expect(requestedScopes("google", ["gmail", "gmailSend", "calendar", "drive"]).join(" ")).not.toMatch(/gmail\.modify|mail\.google\.com/);
    // Microsoft is not incremental: families change nothing.
    expect(requestedScopes("microsoft", ["outlook"])).toEqual([...OAUTH_PROVIDERS.microsoft.scopes]);
  });

  it("uses the common Microsoft authority with a localhost redirect", () => {
    const url = new URL(buildAuthorizationUrl({ provider: "microsoft", clientId: "cid", redirectUri: "http://localhost:5555", state: "st", codeChallenge: "ch", nonce: "no" }));
    expect(url.origin + url.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
    expect(url.searchParams.get("prompt")).toBe("select_account");
    expect(url.searchParams.get("scope")).toContain("offline_access");
    expect(url.searchParams.get("scope")).toContain("Mail.Send");
  });
});

describe("the loopback callback", () => {
  const base = { method: "GET", hostHeader: "127.0.0.1:5555", remoteAddress: "127.0.0.1", port: 5555, expectedState: "expected-state" };

  it("accepts the exact state and returns the code", () => {
    expect(judgeCallback({ ...base, rawUrl: "/?state=expected-state&code=abc" })).toEqual({ kind: "code", code: "abc" });
  });

  it("rejects a wrong or missing state without ending the sign-in", () => {
    expect(judgeCallback({ ...base, rawUrl: "/?state=other&code=abc" })).toMatchObject({ kind: "reject", status: 400 });
    expect(judgeCallback({ ...base, rawUrl: "/?code=abc" })).toMatchObject({ kind: "reject", status: 400 });
  });

  it("rejects a request that did not come from this machine", () => {
    expect(judgeCallback({ ...base, remoteAddress: "192.168.1.20", rawUrl: "/?state=expected-state&code=abc" })).toMatchObject({ kind: "reject", status: 403 });
  });

  it("rejects a foreign Host header (DNS rebinding) and non-GET methods", () => {
    expect(judgeCallback({ ...base, hostHeader: "evil.example:5555", rawUrl: "/?state=expected-state&code=abc" })).toMatchObject({ kind: "reject", status: 400 });
    expect(judgeCallback({ ...base, hostHeader: "127.0.0.1:6666", rawUrl: "/?state=expected-state&code=abc" })).toMatchObject({ kind: "reject" });
    expect(judgeCallback({ ...base, method: "POST", rawUrl: "/?state=expected-state&code=abc" })).toMatchObject({ kind: "reject", status: 405 });
  });

  it("ignores other paths and reports a denied consent", () => {
    expect(judgeCallback({ ...base, rawUrl: "/favicon.ico" })).toEqual({ kind: "ignore" });
    expect(judgeCallback({ ...base, rawUrl: "/?state=expected-state&error=access_denied" })).toEqual({ kind: "denied", message: expect.stringContaining("nothing changed") });
  });
});

describe("identity tokens", () => {
  it("identifies a Google account by sub and lowercases the email", () => {
    expect(identityFromIdToken({ provider: "google", idToken: jwt(googleClaims("n1")), clientId: GOOGLE_CLIENT.clientId, nonce: "n1" }))
      .toEqual({ accountId: "google:110169484474386276334", subject: "110169484474386276334", email: "person@example.com", name: "Pat Person" });
  });

  it("refuses a wrong issuer, audience, nonce, expiry or unverified email", () => {
    const check = (claims: Record<string, unknown>) => () => identityFromIdToken({ provider: "google", idToken: jwt(claims), clientId: GOOGLE_CLIENT.clientId, nonce: "n1" });
    expect(check(googleClaims("n1", { iss: "https://evil.example" }))).toThrow(/issuer/);
    expect(check(googleClaims("n1", { aud: "someone-else" }))).toThrow(/different app/);
    expect(check(googleClaims("other"))).toThrow(/does not belong/);
    expect(check(googleClaims("n1", { exp: Math.floor(Date.now() / 1000) - 3600 }))).toThrow(/expired/);
    expect(check(googleClaims("n1", { email_verified: false }))).toThrow(/not verified/);
  });

  it("identifies a Microsoft account by tenant and object id, checking the tenant issuer", () => {
    expect(identityFromIdToken({ provider: "microsoft", idToken: jwt(microsoftClaims("n2")), clientId: MS_CLIENT.clientId, nonce: "n2" }))
      .toMatchObject({ accountId: `microsoft:${TENANT}.${OID}`, tenant: TENANT, email: "pat@outlook.com" });
    expect(() => identityFromIdToken({
      provider: "microsoft",
      idToken: jwt(microsoftClaims("n2", { iss: "https://login.microsoftonline.com/72f988bf-86f1-41af-91ab-2d7cd011db47/v2.0" })),
      clientId: MS_CLIENT.clientId,
      nonce: "n2",
    })).toThrow(/issuer/);
  });
});

describe("client configuration", () => {
  it("reports a provider as not configured without its client id, and removes the variables", () => {
    const env: NodeJS.ProcessEnv = { ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "gid", ATOMIC_MICROSOFT_OAUTH_CLIENT_ID: "" };
    expect(takeOAuthClients(env)).toEqual({});
    expect(env).toEqual({});
    const full: NodeJS.ProcessEnv = { ATOMIC_GOOGLE_OAUTH_CLIENT_ID: "gid", ATOMIC_GOOGLE_OAUTH_CLIENT_SECRET: "gs", ATOMIC_MICROSOFT_OAUTH_CLIENT_ID: "mid" };
    expect(takeOAuthClients(full)).toEqual({ google: { clientId: "gid", clientSecret: "gs" }, microsoft: { clientId: "mid" } });
  });

  it("answers configured:false per provider and refuses to connect one", async () => {
    const accounts = manager({ vault: new MemoryVault(), clients: { microsoft: MS_CLIENT } });
    expect(accounts.status().providers.map((p) => [p.id, p.configured])).toEqual([["google", false], ["microsoft", true]]);
    await expect(accounts.startConnect("google")).rejects.toMatchObject({ code: "not_configured" });
  });

  it("refuses to add accounts when the credential store is unavailable", async () => {
    const accounts = manager({ vault: new UnavailableAccountVault(), clients: { google: GOOGLE_CLIENT } });
    expect(accounts.status().storage).toBe("unavailable");
    await expect(accounts.startConnect("google")).rejects.toMatchObject({ code: "store_unavailable" });
  });

  it("only honours a token endpoint override over https or loopback", () => {
    expect(tokenEndpoint("google", { OMB_OAUTH_GOOGLE_TOKEN_URL: "http://127.0.0.1:9/token" })).toBe("http://127.0.0.1:9/token");
    expect(tokenEndpoint("google", { OMB_OAUTH_GOOGLE_TOKEN_URL: "http://attacker.example/token" })).toBe(OAUTH_PROVIDERS.google.tokenUrl);
    expect(tokenEndpoint("google", { OMB_OAUTH_GOOGLE_TOKEN_URL: "https://attacker.example/token" })).toBe(OAUTH_PROVIDERS.google.tokenUrl);
  });
});

describe("connecting and refreshing accounts", () => {
  it("connects over the loopback listener, stores the refresh token, and never exposes it", async () => {
    const log = vi.spyOn(console, "log");
    const error = vi.spyOn(console, "error");
    const warn = vi.spyOn(console, "warn");
    let nonce = "";
    const { stub, calls } = tokenStub((form) => {
      expect(form.get("grant_type")).toBe("authorization_code");
      return { body: { access_token: "ya29.access-one", expires_in: 3599, refresh_token: "1//refresh-secret", scope: `openid ${Object.values(OAUTH_PROVIDERS.google.families).join(" ")}`, id_token: jwt(googleClaims(nonce)), token_type: "Bearer" } };
    });
    const vault = new MemoryVault();
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    const session = await accounts.startConnect("google");
    const authorize = new URL(session.url!);
    nonce = authorize.searchParams.get("nonce")!;
    const redirect = authorize.searchParams.get("redirect_uri")!;
    const state = authorize.searchParams.get("state")!;
    expect((await fetch(`${redirect}/?state=nope&code=x`)).status).toBe(400);
    const done = await fetch(`${redirect}/?state=${encodeURIComponent(state)}&code=real-code`);
    expect(done.status).toBe(200);
    expect(await done.text()).toContain("person@example.com is now connected");

    expect(calls).toHaveLength(1);
    const form = calls[0]!.form;
    expect(form.get("code")).toBe("real-code");
    expect(form.get("redirect_uri")).toBe(redirect);
    expect(pkceChallenge(form.get("code_verifier")!)).toBe(authorize.searchParams.get("code_challenge"));
    expect(form.get("client_secret")).toBe(GOOGLE_CLIENT.clientSecret);

    expect(accounts.connectSession(session.id)).toMatchObject({ state: "connected", email: "person@example.com" });
    expect(vault.data["google:110169484474386276334"]).toMatchObject({ refreshToken: "1//refresh-secret", email: "person@example.com" });
    const status = JSON.stringify(accounts.status());
    expect(status).toContain("person@example.com");
    expect(status).not.toContain("refresh-secret");
    expect(status).not.toContain("access-one");
    expect(JSON.stringify(accounts.connectSession(session.id))).not.toMatch(/secret|access-one|real-code/);

    // The listener answered its one callback and is gone.
    await expect(fetch(`${redirect}/?state=${encodeURIComponent(state)}&code=again`)).rejects.toThrow();

    const printed = [...log.mock.calls, ...error.mock.calls, ...warn.mock.calls].flat().map(String).join("\n");
    expect(printed).not.toMatch(/refresh-secret|access-one|desktop-secret/);
  });

  it("connecting the same account again updates it instead of adding a copy", async () => {
    let nonce = "";
    let refresh = "first-refresh";
    const { stub, calls } = tokenStub(() => ({ body: { access_token: "a", expires_in: 3600, refresh_token: refresh, id_token: jwt(googleClaims(nonce)) } }));
    const vault = new MemoryVault();
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    for (const next of ["first-refresh", "second-refresh"]) {
      refresh = next;
      const session = await accounts.startConnect("google");
      const url = new URL(session.url!);
      nonce = url.searchParams.get("nonce")!;
      await fetch(`${url.searchParams.get("redirect_uri")}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&code=c`);
    }
    expect(calls).toHaveLength(2);
    expect(Object.keys(vault.data)).toEqual(["google:110169484474386276334"]);
    expect(vault.data["google:110169484474386276334"]!.refreshToken).toBe("second-refresh");
  });

  it("a denied consent fails the sign-in and saves nothing", async () => {
    const { stub, calls } = tokenStub(() => ({ body: {} }));
    const vault = new MemoryVault();
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    const session = await accounts.startConnect("google");
    const url = new URL(session.url!);
    await fetch(`${url.searchParams.get("redirect_uri")}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&error=access_denied`);
    expect(accounts.connectSession(session.id)).toMatchObject({ state: "failed", error: expect.stringContaining("nothing changed") });
    expect(calls).toHaveLength(0);
    expect(vault.saves).toHaveLength(0);
  });

  it("turns on one family for a connected account and keeps the rest of its grant", async () => {
    const id = "google:110169484474386276334";
    const vault = new MemoryVault({ [id]: { provider: "google", email: "person@example.com", subject: "110169484474386276334", refreshToken: "old", scopes: ["openid", "email", "profile"], addedAt: 7 } });
    let nonce = "";
    // Google answers with the whole grant because of include_granted_scopes.
    const { stub } = tokenStub(() => ({ body: { access_token: "a", expires_in: 3600, refresh_token: "new", scope: `openid email profile ${OAUTH_PROVIDERS.google.families.calendar}`, id_token: jwt(googleClaims(nonce)) } }));
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    expect(accounts.status().providers[0]!.accounts[0]!.missing).toEqual(["gmail", "gmailSend", "calendar", "drive"]);
    const session = await accounts.startConnect("google", { families: ["calendar"], accountId: id });
    expect(session.families).toEqual(["calendar"]);
    const url = new URL(session.url!);
    expect(url.searchParams.get("login_hint")).toBe("person@example.com");
    nonce = url.searchParams.get("nonce")!;
    await fetch(`${url.searchParams.get("redirect_uri")}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&code=c`);
    expect(accounts.connectSession(session.id)).toMatchObject({ state: "connected" });
    expect(vault.data[id]).toMatchObject({ refreshToken: "new", addedAt: 7 });
    expect(accounts.status().providers[0]!.accounts[0]!.missing).toEqual(["gmail", "gmailSend", "drive"]);
  });

  it("keeps the account and its access when a later permission is refused", async () => {
    const id = "google:110169484474386276334";
    const stored = { provider: "google" as const, email: "person@example.com", subject: "110169484474386276334", refreshToken: "keep", scopes: ["openid", OAUTH_PROVIDERS.google.families.calendar!], addedAt: 7 };
    const vault = new MemoryVault({ [id]: stored });
    const { stub, calls } = tokenStub(() => ({ body: {} }));
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    const session = await accounts.startConnect("google", { families: ["drive"], accountId: id });
    const url = new URL(session.url!);
    await fetch(`${url.searchParams.get("redirect_uri")}/?state=${encodeURIComponent(url.searchParams.get("state")!)}&error=access_denied`);
    expect(accounts.connectSession(session.id)).toMatchObject({ state: "failed", error: expect.stringContaining("you can turn it on later") });
    expect(calls).toHaveLength(0);
    expect(vault.data[id]).toEqual(stored);
  });

  it("refuses to add permissions to an account that is not connected", async () => {
    const accounts = manager({ vault: new MemoryVault(), clients: { google: GOOGLE_CLIENT }, fetch: tokenStub(() => ({ body: {} })).stub, env: {} });
    await expect(accounts.startConnect("google", { families: ["drive"], accountId: "google:404" })).rejects.toMatchObject({ code: "no_such_account" });
  });

  it("persists Microsoft's rotated refresh token on refresh", async () => {
    const stored: StoredOAuthAccounts = {
      [`microsoft:${TENANT}.${OID}`]: { provider: "microsoft", email: "pat@outlook.com", subject: OID, tenant: TENANT, refreshToken: "M.old-refresh", scopes: ["Mail.ReadWrite", "Mail.Send", "Calendars.ReadWrite", "Files.Read.All"], addedAt: 1 },
    };
    const { stub, calls } = tokenStub((form) => {
      expect(form.get("grant_type")).toBe("refresh_token");
      expect(form.get("refresh_token")).toBe("M.old-refresh");
      return { body: { access_token: "eyJ.graph-access", expires_in: 3600, refresh_token: "M.new-refresh", scope: "Mail.ReadWrite" } };
    });
    const vault = new MemoryVault(stored);
    const accounts = manager({ vault, clients: { microsoft: MS_CLIENT }, fetch: stub, env: {} });
    const id = `microsoft:${TENANT}.${OID}`;
    const [first, second] = await Promise.all([accounts.accessToken(id), accounts.accessToken(id)]);
    expect(first).toBe("eyJ.graph-access");
    expect(second).toBe("eyJ.graph-access");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.form.get("scope")).toContain("offline_access");
    expect(vault.data[id]!.refreshToken).toBe("M.new-refresh");
    expect(await accounts.accessToken(id)).toBe("eyJ.graph-access");
    expect(calls).toHaveLength(1);
  });

  it("marks an account for sign-in again when the provider revokes it", async () => {
    const id = "google:42";
    const vault = new MemoryVault({ [id]: { provider: "google", email: "p@example.com", subject: "42", refreshToken: "revoked", scopes: [], addedAt: 1 } });
    const { stub } = tokenStub(() => ({ status: 400, body: { error: "invalid_grant", error_description: "Token has been expired or revoked." } }));
    const accounts = manager({ vault, clients: { google: GOOGLE_CLIENT }, fetch: stub, env: {} });
    await expect(accounts.accessToken(id)).rejects.toBeInstanceOf(ReauthRequiredError);
    expect(vault.data[id]!.status).toBe("reauth");
    expect(accounts.status().providers[0]!.accounts[0]).toMatchObject({ status: "reauth" });
  });

  it("names the tool families whose permission was not granted", () => {
    expect(missingFamilies("google", [OAUTH_PROVIDERS.google.families.gmail!])).toEqual(["gmailSend", "calendar", "drive"]);
    // Accounts connected before the scopes were narrowed keep every family.
    expect(missingFamilies("google", [
      "https://www.googleapis.com/auth/gmail.modify", "https://www.googleapis.com/auth/calendar.events", "https://www.googleapis.com/auth/drive.readonly",
    ])).toEqual([]);
    expect(missingFamilies("microsoft", ["https://graph.microsoft.com/Mail.ReadWrite", "calendars.readwrite", "Files.Read.All"])).toEqual([]);
  });
});

describe("account vaults", () => {
  it("encrypts the file vault under providers/ with 0600 files", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oauth-vault-"));
    const vault = new FileAccountVault(dir);
    const accounts: StoredOAuthAccounts = { "google:7": { provider: "google", email: "a@b.co", subject: "7", refreshToken: "plain-refresh-token", scopes: ["x"], addedAt: 5 } };
    await vault.save(accounts);
    const file = join(dir, "providers", "oauth-accounts", "accounts.enc");
    expect(readFileSync(file, "utf8")).not.toContain("plain-refresh-token");
    expect(readFileSync(file, "utf8")).not.toContain("a@b.co");
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(join(dir, "providers", "oauth-accounts", "key")).mode & 0o777).toBe(0o600);
    }
    expect(new FileAccountVault(dir).load()).toEqual(accounts);
  });

  it("round-trips a desktop save through the private parent message", async () => {
    const sent: unknown[] = [];
    const vault = new DesktopAccountVault({}, (message) => { sent.push(message); return true; });
    const saving = vault.save({ "google:1": { provider: "google", email: "a@b.co", subject: "1", refreshToken: "r", scopes: [], addedAt: 1 } });
    const message = sent[0] as { type: string; requestId: string };
    expect(message.type).toBe("openmausbot:oauth-accounts-save");
    expect(vault.receive({ data: { type: "openmausbot:oauth-accounts-save-result", requestId: message.requestId, ok: true } })).toBe(true);
    await expect(saving).resolves.toBeUndefined();
    const failing = vault.save({});
    const second = sent[1] as { requestId: string };
    vault.receive({ type: "openmausbot:oauth-accounts-save-result", requestId: second.requestId, ok: false, error: "disk full" });
    await expect(failing).rejects.toThrow("disk full");
  });

  it("takes the spawn-time account map out of the environment and drops malformed entries", () => {
    const env: NodeJS.ProcessEnv = {
      OMB_OAUTH_ACCOUNTS: JSON.stringify({
        "google:1": { provider: "google", email: "a@b.co", subject: "1", refreshToken: "r", scopes: [], addedAt: 1 },
        "google:2": { provider: "microsoft", email: "x@y.z", subject: "2", refreshToken: "r", scopes: [], addedAt: 1 },
        "bad id": { provider: "google" },
      }),
    };
    expect(Object.keys(takeAccountsFromEnvironment(env))).toEqual(["google:1"]);
    expect(env.OMB_OAUTH_ACCOUNTS).toBeUndefined();
    expect(parseStoredAccounts("nope")).toEqual({});
  });
});
