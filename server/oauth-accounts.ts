// Atomic's own Google and Microsoft sign-in: PKCE authorization-code flow
// through a single-use loopback listener, refresh tokens in the account
// vault, access tokens only in memory.
//
// The listener is deliberately NOT a route on the main server: bots' shells
// can reach that port, and a callback route there would let one of them race
// a real sign-in. Each Connect opens its own listener on a random loopback
// port that answers one valid callback (strict `state`) and then closes, or
// closes on its own after ten minutes.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { z } from "zod";

import {
  GOOGLE_BROADER_SCOPES,
  OAUTH_PROVIDERS,
  OAUTH_PROVIDER_IDS,
  accountProvider,
  type AccountConnectSession,
  type AccountToolFamily,
  type AccountsStatus,
  type ConnectedAccount,
  type OAuthProviderId,
} from "../shared/oauth-providers.ts";
import type { OAuthAccountVault, StoredOAuthAccount, StoredOAuthAccounts } from "./oauth-account-vault.ts";
import { MAX_OAUTH_ACCOUNTS } from "./oauth-account-vault.ts";

export const CONNECT_TIMEOUT_MS = 10 * 60_000;
const FINISHED_SESSION_TTL_MS = 10 * 60_000;
const HTTP_TIMEOUT_MS = 30_000;
const ACCESS_TOKEN_SKEW_MS = 60_000;
const ID_TOKEN_CLOCK_SKEW_S = 300;

export interface OAuthClient {
  clientId: string;
  clientSecret?: string;
}
export type OAuthClients = Partial<Record<OAuthProviderId, OAuthClient>>;

/** The OAuth clients this build ships or the environment names, read once
 * and removed from the environment so no child process inherits them. */
export function takeOAuthClients(env: NodeJS.ProcessEnv = process.env): OAuthClients {
  const clients: OAuthClients = {};
  for (const id of OAUTH_PROVIDER_IDS) {
    const provider = OAUTH_PROVIDERS[id];
    const clientId = env[provider.clientIdEnv]?.trim();
    const clientSecret = provider.clientSecretEnv ? env[provider.clientSecretEnv]?.trim() : undefined;
    delete env[provider.clientIdEnv];
    if (provider.clientSecretEnv) delete env[provider.clientSecretEnv];
    if (!clientId) continue;
    // Google's token endpoint requires the installed-app secret, so a Google
    // client without one cannot finish a sign-in.
    if (provider.clientSecretEnv && !clientSecret) continue;
    clients[id] = { clientId, ...(clientSecret ? { clientSecret } : {}) };
  }
  return clients;
}

/** Token endpoint per provider. OMB_OAUTH_<PROVIDER>_TOKEN_URL replaces it
 * for isolated verification against a local stub.
 * Loopback only: an authorization code must never reach another host. */
export function tokenEndpoint(provider: OAuthProviderId, env: NodeJS.ProcessEnv = process.env): string {
  const override = env[`OMB_OAUTH_${provider.toUpperCase()}_TOKEN_URL`]?.trim();
  if (override) {
    try {
      const url = new URL(override);
      if (url.protocol === "http:" && isLoopbackHost(url.hostname)) return url.toString();
    } catch {
      // ignored: fall back to the real endpoint
    }
  }
  return OAUTH_PROVIDERS[provider].tokenUrl;
}

function base64url(buffer: Buffer): string {
  return buffer.toString("base64url");
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(48));
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return base64url(createHash("sha256").update(verifier, "ascii").digest());
}

export function buildAuthorizationUrl(input: {
  provider: OAuthProviderId;
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string;
  /** Tool families to ask for on top of signing in (incremental providers). */
  families?: readonly AccountToolFamily[];
  /** The account being given more access: skips Google's account chooser. */
  loginHint?: string;
}): string {
  const provider = OAUTH_PROVIDERS[input.provider];
  const url = new URL(provider.authorizeUrl);
  const params: Record<string, string> = {
    client_id: input.clientId,
    response_type: "code",
    redirect_uri: input.redirectUri,
    scope: requestedScopes(input.provider, input.families).join(" "),
    state: input.state,
    nonce: input.nonce,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    ...provider.authorizeParams,
  };
  if (input.loginHint) {
    params.login_hint = input.loginHint;
    if (input.provider === "google") params.prompt = "consent";
  }
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return url.toString();
}

/** Sign-in scopes plus, for an incremental provider, the scopes of the
 * families asked for. A non-incremental provider always asks for all. */
export function requestedScopes(provider: OAuthProviderId, families: readonly AccountToolFamily[] = []): string[] {
  const definition = OAUTH_PROVIDERS[provider];
  const scopes = [...definition.scopes];
  if (!definition.incremental) return scopes;
  for (const family of families) {
    const scope = definition.families[family];
    if (scope && !scopes.includes(scope)) scopes.push(scope);
  }
  return scopes;
}

export function isLoopbackHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return host === "127.0.0.1" || host === "::1" || host === "localhost";
}

function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

function sameSecret(expected: string, received: string): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
}

export type CallbackVerdict =
  | { kind: "ignore" }
  | { kind: "reject"; status: number; message: string }
  | { kind: "denied"; message: string }
  | { kind: "code"; code: string };

/** Judge one request to the loopback listener. Only a GET to "/" from this
 * machine, addressed to the listener's own host and port, carrying the
 * exact `state` this sign-in created, can finish it. Anything else is
 * refused without ending the sign-in, so a stray local request cannot
 * cancel the person's real one. */
export function judgeCallback(input: {
  method: string | undefined;
  rawUrl: string | undefined;
  hostHeader: string | undefined;
  remoteAddress: string | undefined;
  port: number;
  expectedState: string;
}): CallbackVerdict {
  if (!isLoopbackAddress(input.remoteAddress)) return { kind: "reject", status: 403, message: "Only this computer can finish a sign-in." };
  let url: URL;
  try {
    url = new URL(input.rawUrl ?? "/", "http://127.0.0.1");
  } catch {
    return { kind: "reject", status: 400, message: "Invalid request." };
  }
  if (url.pathname !== "/") return { kind: "ignore" };
  if (input.method !== "GET") return { kind: "reject", status: 405, message: "Invalid request." };
  const host = (input.hostHeader ?? "").toLowerCase();
  const allowedHosts = [`127.0.0.1:${input.port}`, `localhost:${input.port}`, `[::1]:${input.port}`];
  if (!allowedHosts.includes(host)) return { kind: "reject", status: 400, message: "Invalid request." };
  const state = url.searchParams.get("state") ?? "";
  if (!state || !sameSecret(input.expectedState, state)) {
    return { kind: "reject", status: 400, message: "This sign-in link does not match the one Atomic started. Go back to Atomic and try again." };
  }
  const error = url.searchParams.get("error");
  if (error) {
    const description = url.searchParams.get("error_description") ?? "";
    return {
      kind: "denied",
      message: error === "access_denied"
        ? "You chose not to allow it, so nothing changed. Atomic works without it, and you can turn it on later."
        : `Sign-in failed: ${(description || error).slice(0, 200)}`,
    };
  }
  const code = url.searchParams.get("code");
  if (!code || code.length > 4096) return { kind: "reject", status: 400, message: "The sign-in response had no code." };
  return { kind: "code", code };
}

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.coerce.number().int().positive().optional(),
  refresh_token: z.string().min(1).optional(),
  scope: z.string().optional(),
  id_token: z.string().optional(),
  token_type: z.string().optional(),
});
type TokenResponse = z.infer<typeof tokenResponseSchema>;

const tokenErrorSchema = z.object({ error: z.string().max(200), error_description: z.string().optional() });

export class OAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export class ReauthRequiredError extends Error {}

async function postToken(fetcher: typeof fetch, url: string, form: Record<string, string>): Promise<TokenResponse> {
  const response = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams(form).toString(),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });
  const text = await response.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    body = null;
  }
  if (!response.ok) {
    const parsed = tokenErrorSchema.safeParse(body);
    const code = parsed.success ? parsed.data.error : `http_${response.status}`;
    // Descriptions never contain tokens; keep them short and single-line.
    const description = parsed.success ? (parsed.data.error_description ?? "").split(/\r?\n/)[0]!.slice(0, 200) : "";
    throw new OAuthError(code, description ? `${code}: ${description}` : `The sign-in service returned ${code}`);
  }
  const parsed = tokenResponseSchema.safeParse(body);
  if (!parsed.success) throw new OAuthError("invalid_response", "The sign-in service returned an unexpected response");
  return parsed.data;
}

const googleClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  sub: z.string().regex(/^[A-Za-z0-9._-]{1,180}$/),
  email: z.string().email(),
  email_verified: z.boolean().optional(),
  name: z.string().optional(),
  nonce: z.string().optional(),
});

const microsoftClaimsSchema = z.object({
  iss: z.string(),
  aud: z.union([z.string(), z.array(z.string())]),
  exp: z.number(),
  tid: z.string().regex(/^[0-9a-f-]{36}$/i),
  oid: z.string().regex(/^[0-9a-f-]{36}$/i),
  email: z.string().optional(),
  preferred_username: z.string().optional(),
  name: z.string().optional(),
  nonce: z.string().optional(),
});

export interface AccountIdentity {
  accountId: string;
  subject: string;
  tenant?: string;
  email: string;
  name?: string;
}

function decodeJwtPayload(token: string): unknown {
  const parts = token.split(".");
  if (parts.length !== 3) throw new OAuthError("invalid_id_token", "The sign-in service returned an invalid identity token");
  try {
    return JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
  } catch {
    throw new OAuthError("invalid_id_token", "The sign-in service returned an invalid identity token");
  }
}

function audienceMatches(aud: string | string[], clientId: string): boolean {
  return Array.isArray(aud) ? aud.includes(clientId) : aud === clientId;
}

/** The account behind an id_token received straight from the provider's
 * token endpoint over TLS (OIDC Core 3.1.3.7 lets TLS stand in for the
 * signature there). The issuer, audience, expiry and nonce still have to
 * match this exact sign-in. */
export function identityFromIdToken(input: {
  provider: OAuthProviderId;
  idToken: string | undefined;
  clientId: string;
  nonce: string;
  nowMs?: number;
}): AccountIdentity {
  if (!input.idToken) throw new OAuthError("invalid_id_token", "The sign-in service did not say which account signed in");
  const payload = decodeJwtPayload(input.idToken);
  const now = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const fail = (message: string) => new OAuthError("invalid_id_token", message);
  if (input.provider === "google") {
    const parsed = googleClaimsSchema.safeParse(payload);
    if (!parsed.success) throw fail("Google did not share the account's email address");
    const claims = parsed.data;
    if (claims.iss !== "https://accounts.google.com" && claims.iss !== "accounts.google.com") throw fail("The identity token came from an unexpected issuer");
    if (!audienceMatches(claims.aud, input.clientId)) throw fail("The identity token was issued to a different app");
    if (claims.exp + ID_TOKEN_CLOCK_SKEW_S < now) throw fail("The identity token has expired");
    if (claims.nonce !== input.nonce) throw fail("The identity token does not belong to this sign-in");
    if (claims.email_verified === false) throw fail("This Google account's email address is not verified");
    return { accountId: `google:${claims.sub}`, subject: claims.sub, email: claims.email.toLowerCase(), ...(claims.name ? { name: claims.name.slice(0, 200) } : {}) };
  }
  const parsed = microsoftClaimsSchema.safeParse(payload);
  if (!parsed.success) throw fail("Microsoft did not say which account signed in");
  const claims = parsed.data;
  const tenant = claims.tid.toLowerCase();
  if (claims.iss !== `https://login.microsoftonline.com/${tenant}/v2.0`) throw fail("The identity token came from an unexpected issuer");
  if (!audienceMatches(claims.aud, input.clientId)) throw fail("The identity token was issued to a different app");
  if (claims.exp + ID_TOKEN_CLOCK_SKEW_S < now) throw fail("The identity token has expired");
  if (claims.nonce !== input.nonce) throw fail("The identity token does not belong to this sign-in");
  const email = [claims.email, claims.preferred_username].find((value) => value && /^[^\s@]+@[^\s@]+$/.test(value));
  if (!email) throw fail("Microsoft did not share this account's email address");
  const oid = claims.oid.toLowerCase();
  return {
    accountId: `microsoft:${tenant}.${oid}`,
    subject: oid,
    tenant,
    email: email.toLowerCase(),
    ...(claims.name ? { name: claims.name.slice(0, 200) } : {}),
  };
}

/** Normalize a granted-scope string for comparison: Microsoft may prefix
 * Graph scopes with its resource URL and does not preserve case. */
function scopeSet(scopes: readonly string[]): Set<string> {
  const set = new Set(scopes.map((scope) => scope.replace(/^https:\/\/graph\.microsoft\.com\//i, "").toLowerCase()));
  // A broader Google scope an older Atomic asked for covers the narrower ones.
  for (const [broader, covers] of Object.entries(GOOGLE_BROADER_SCOPES)) {
    if (set.has(broader.toLowerCase())) for (const scope of covers) set.add(scope.toLowerCase());
  }
  return set;
}

export function missingFamilies(provider: OAuthProviderId, scopes: readonly string[]): AccountToolFamily[] {
  const granted = scopeSet(scopes);
  return (Object.entries(OAUTH_PROVIDERS[provider].families) as Array<[AccountToolFamily, string]>)
    .filter(([, scope]) => !granted.has(scope.toLowerCase()))
    .map(([family]) => family);
}

export function familyGranted(account: Pick<StoredOAuthAccount, "provider" | "scopes">, family: AccountToolFamily): boolean {
  return !missingFamilies(account.provider, account.scopes).includes(family);
}

interface LoopbackListener {
  port: number;
  redirectUri: string;
  close(): void;
}

type Listen = (host: "127.0.0.1" | "localhost", handler: (req: IncomingMessage, res: ServerResponse, port: number) => void) => Promise<LoopbackListener>;

function listenOn(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (error: Error) => reject(error);
    server.once("error", onError);
    server.listen(port, host, () => {
      server.off("error", onError);
      resolve();
    });
  });
}

/** A random-port listener on this machine's loopback. For a `localhost`
 * redirect the same port is also opened on ::1 when the machine has IPv6
 * loopback, since the browser may resolve localhost to either. */
export const listenLoopback: Listen = async (host, handler) => {
  let port = 0;
  const servers: Server[] = [];
  const make = () => {
    const server = createServer((req, res) => handler(req, res, port));
    server.requestTimeout = 15_000;
    server.headersTimeout = 10_000;
    return server;
  };
  const primary = make();
  await listenOn(primary, 0, "127.0.0.1");
  servers.push(primary);
  port = (primary.address() as AddressInfo).port;
  if (host === "localhost") {
    const secondary = make();
    try {
      await listenOn(secondary, port, "::1");
      servers.push(secondary);
    } catch {
      secondary.close();
    }
  }
  return {
    port,
    redirectUri: `http://${host}:${port}`,
    // Stop accepting at once, but let a response being written (the page
    // that tells the person they are done) reach the browser first.
    close: () => {
      for (const server of servers) {
        server.close();
        server.closeIdleConnections?.();
        setTimeout(() => server.closeAllConnections?.(), 2_000).unref?.();
      }
    },
  };
};

const RESULT_PAGE = (title: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>` +
  `<style>body{font-family:-apple-system,system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;color:#222;background:#f6f5f2}` +
  `@media (prefers-color-scheme:dark){body{color:#eee;background:#1c1c1e}}main{max-width:28rem;padding:1.5rem;text-align:center}</style>` +
  `</head><body><main><h1>${title}</h1><p>${body}</p></main></body></html>`;

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}

function respondPage(res: ServerResponse, status: number, title: string, body: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    "referrer-policy": "no-referrer",
  });
  res.end(RESULT_PAGE(escapeHtml(title), escapeHtml(body)));
}

interface PendingConnect {
  session: AccountConnectSession;
  client: OAuthClient;
  verifier: string;
  state: string;
  nonce: string;
  redirectUri: string;
  listener?: LoopbackListener;
  timer?: NodeJS.Timeout;
  settled: boolean;
}

export interface OAuthAccountsOptions {
  vault: OAuthAccountVault;
  clients: OAuthClients;
  fetch?: typeof fetch;
  now?: () => number;
  listen?: Listen;
  env?: NodeJS.ProcessEnv;
  /** Called after any change clients should see (connect, remove, reauth). */
  changed?: () => void;
}

export class OAuthAccounts {
  private stored: StoredOAuthAccounts;
  private readonly vault: OAuthAccountVault;
  private readonly clients: OAuthClients;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly listen: Listen;
  private readonly env: NodeJS.ProcessEnv;
  private readonly changed: () => void;
  private readonly sessions = new Map<string, PendingConnect>();
  private readonly accessTokens = new Map<string, { token: string; expiresAt: number }>();
  private readonly refreshing = new Map<string, Promise<string>>();
  private writes: Promise<unknown> = Promise.resolve();

  constructor(options: OAuthAccountsOptions) {
    this.vault = options.vault;
    this.stored = options.vault.load();
    this.clients = options.clients;
    this.fetcher = options.fetch ?? fetch;
    this.now = options.now ?? Date.now;
    this.listen = options.listen ?? listenLoopback;
    this.env = options.env ?? process.env;
    this.changed = options.changed ?? (() => {});
  }

  get storage(): AccountsStatus["storage"] {
    return this.vault.kind;
  }

  configured(provider: OAuthProviderId): boolean {
    return Boolean(this.clients[provider]);
  }

  accounts(): ConnectedAccount[] {
    return Object.entries(this.stored)
      .map(([id, account]) => publicAccount(id, account))
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.email.localeCompare(b.email));
  }

  account(accountId: string): (StoredOAuthAccount & { id: string }) | null {
    const account = Object.hasOwn(this.stored, accountId) ? this.stored[accountId] : undefined;
    return account ? { ...structuredClone(account), id: accountId } : null;
  }

  status(): AccountsStatus {
    const accounts = this.accounts();
    return {
      storage: this.vault.kind,
      providers: OAUTH_PROVIDER_IDS.map((id) => ({
        id,
        label: OAUTH_PROVIDERS[id].label,
        configured: this.configured(id),
        accounts: accounts.filter((account) => account.provider === id),
      })),
    };
  }

  /** Serialize every write: each derives from the latest committed map. */
  private mutate(derive: (current: StoredOAuthAccounts) => StoredOAuthAccounts | null): Promise<void> {
    const run = async () => {
      const next = derive(structuredClone(this.stored));
      if (!next) return;
      await this.vault.save(next);
      this.stored = next;
      this.changed();
    };
    const work = this.writes.then(run, run);
    this.writes = work.catch(() => {});
    return work;
  }

  /** Start a sign-in. `families` asks for those tool families too (Google
   * adds them to what the account already allowed); `accountId` names the
   * connected account being given them, so Google skips its chooser. */
  async startConnect(provider: OAuthProviderId, options: { families?: readonly AccountToolFamily[]; accountId?: string } = {}): Promise<AccountConnectSession> {
    const client = this.clients[provider];
    const definition = OAUTH_PROVIDERS[provider];
    const families = definition.incremental
      ? [...new Set(options.families ?? [])].filter((family) => Object.hasOwn(definition.families, family))
      : [];
    const existing = options.accountId ? this.account(options.accountId) : null;
    if (options.accountId && (!existing || existing.provider !== provider)) {
      throw new OAuthError("no_such_account", "That account is no longer connected. Connect it again.");
    }
    if (!client) throw new OAuthError("not_configured", `${OAUTH_PROVIDERS[provider].label} sign-in is not set up in this build yet.`);
    if (this.vault.kind === "unavailable") {
      throw new OAuthError("store_unavailable", "Atomic could not open this computer's secure credential store this launch, so accounts cannot be saved. Quit and reopen Atomic, then try again.");
    }
    for (const pending of this.sessions.values()) {
      if (pending.session.provider === provider && !pending.settled) this.finish(pending, "cancelled");
    }
    this.sweep();
    const { verifier, challenge } = createPkcePair();
    const state = base64url(randomBytes(32));
    const nonce = base64url(randomBytes(24));
    const id = randomUUID();
    const pending: PendingConnect = {
      session: { id, provider, ...(families.length ? { families } : {}), state: "waiting", expiresAt: this.now() + CONNECT_TIMEOUT_MS },
      client,
      verifier,
      state,
      nonce,
      redirectUri: "",
      settled: false,
    };
    const listener = await this.listen(OAUTH_PROVIDERS[provider].redirectHost, (req, res, port) => this.onCallback(pending, req, res, port));
    pending.listener = listener;
    pending.redirectUri = listener.redirectUri;
    pending.session.url = buildAuthorizationUrl({
      provider,
      clientId: client.clientId,
      redirectUri: listener.redirectUri,
      state,
      codeChallenge: challenge,
      nonce,
      families,
      ...(existing ? { loginHint: existing.email } : {}),
    });
    pending.timer = setTimeout(() => this.finish(pending, "expired", "The sign-in took too long. Try again."), CONNECT_TIMEOUT_MS);
    pending.timer.unref?.();
    this.sessions.set(id, pending);
    return structuredClone(pending.session);
  }

  connectSession(id: string): AccountConnectSession | null {
    this.sweep();
    const pending = this.sessions.get(id);
    return pending ? structuredClone(pending.session) : null;
  }

  cancelConnect(id: string): AccountConnectSession | null {
    const pending = this.sessions.get(id);
    if (!pending) return null;
    if (!pending.settled) this.finish(pending, "cancelled");
    return structuredClone(pending.session);
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, pending] of this.sessions) {
      if (pending.settled && pending.session.expiresAt + FINISHED_SESSION_TTL_MS < now) this.sessions.delete(id);
    }
  }

  private finish(pending: PendingConnect, state: AccountConnectSession["state"], error?: string, email?: string): void {
    if (pending.settled) return;
    pending.settled = true;
    if (pending.timer) clearTimeout(pending.timer);
    pending.listener?.close();
    pending.session.state = state;
    delete pending.session.url;
    if (error) pending.session.error = error;
    if (email) pending.session.email = email;
    pending.session.expiresAt = this.now();
  }

  private onCallback(pending: PendingConnect, req: IncomingMessage, res: ServerResponse, port: number): void {
    if (pending.settled || pending.session.state !== "waiting") {
      respondPage(res, 410, "Sign-in already finished", "You can close this window and return to Atomic.");
      return;
    }
    const verdict = judgeCallback({
      method: req.method,
      rawUrl: req.url,
      hostHeader: req.headers.host,
      remoteAddress: req.socket.remoteAddress,
      port,
      expectedState: pending.state,
    });
    if (verdict.kind === "ignore") {
      res.writeHead(404, { "cache-control": "no-store" }).end();
      return;
    }
    if (verdict.kind === "reject") {
      respondPage(res, verdict.status, "Sign-in not accepted", verdict.message);
      return;
    }
    if (verdict.kind === "denied") {
      this.finish(pending, "failed", verdict.message);
      respondPage(res, 200, "Sign-in cancelled", `${verdict.message} You can close this window.`);
      return;
    }
    pending.session.state = "finishing";
    void this.completeConnect(pending, verdict.code).then(
      (email) => respondPage(res, 200, "You're connected", `${email} is now connected to Atomic. You can close this window.`),
      (error: unknown) => {
        const message = error instanceof Error ? error.message : "The sign-in could not be finished.";
        respondPage(res, 200, "Sign-in failed", `${message} Go back to Atomic and try again.`);
      },
    );
  }

  /** Exchange the code, identify the account, and save it. */
  private async completeConnect(pending: PendingConnect, code: string): Promise<string> {
    const provider = pending.session.provider;
    try {
      const tokens = await postToken(this.fetcher, tokenEndpoint(provider, this.env), {
        grant_type: "authorization_code",
        code,
        redirect_uri: pending.redirectUri,
        client_id: pending.client.clientId,
        code_verifier: pending.verifier,
        ...(pending.client.clientSecret ? { client_secret: pending.client.clientSecret } : {}),
      });
      const identity = identityFromIdToken({
        provider,
        idToken: tokens.id_token,
        clientId: pending.client.clientId,
        nonce: pending.nonce,
        nowMs: this.now(),
      });
      if (pending.settled) throw new Error("This sign-in was cancelled.");
      const requested = requestedScopes(provider, pending.session.families);
      await this.mutate((current) => {
        const existing = Object.hasOwn(current, identity.accountId) ? current[identity.accountId] : undefined;
        // Google reports the whole grant (include_granted_scopes), so a
        // returned scope list is the truth. Without one, keep what the
        // account already had and add what was just asked for.
        const scopes = tokens.scope
          ? tokens.scope.split(/\s+/).filter(Boolean)
          : [...new Set([...(existing?.scopes ?? []), ...requested])];
        const refreshToken = tokens.refresh_token ?? existing?.refreshToken;
        if (!refreshToken) {
          throw new OAuthError("no_refresh_token", `${OAUTH_PROVIDERS[provider].label} did not allow offline access for this account.`);
        }
        if (!existing && Object.keys(current).length >= MAX_OAUTH_ACCOUNTS) {
          throw new OAuthError("too_many_accounts", `Atomic can keep at most ${MAX_OAUTH_ACCOUNTS} accounts. Remove one first.`);
        }
        current[identity.accountId] = {
          provider,
          email: identity.email,
          ...(identity.name ? { name: identity.name } : {}),
          subject: identity.subject,
          ...(identity.tenant ? { tenant: identity.tenant } : {}),
          refreshToken,
          scopes: scopes.slice(0, 64).map((scope) => scope.slice(0, 300)),
          addedAt: existing?.addedAt ?? this.now(),
        };
        return current;
      });
      if (tokens.expires_in) {
        this.accessTokens.set(identity.accountId, { token: tokens.access_token, expiresAt: this.now() + tokens.expires_in * 1000 - ACCESS_TOKEN_SKEW_MS });
      }
      this.finish(pending, "connected", undefined, identity.email);
      return identity.email;
    } catch (error) {
      const message = error instanceof Error ? error.message : "The sign-in could not be finished.";
      this.finish(pending, "failed", message);
      throw error;
    }
  }

  async remove(accountId: string): Promise<boolean> {
    if (!Object.hasOwn(this.stored, accountId)) return false;
    await this.mutate((current) => {
      if (!Object.hasOwn(current, accountId)) return null;
      delete current[accountId];
      return current;
    });
    this.accessTokens.delete(accountId);
    return true;
  }

  /** Forget a cached access token the provider just refused. */
  invalidate(accountId: string): void {
    this.accessTokens.delete(accountId);
  }

  /** A live access token, refreshing (once, however many callers ask) when
   * the cached one is missing or about to expire. */
  accessToken(accountId: string): Promise<string> {
    const cached = this.accessTokens.get(accountId);
    if (cached && cached.expiresAt > this.now()) return Promise.resolve(cached.token);
    const inflight = this.refreshing.get(accountId);
    if (inflight) return inflight;
    const work = this.refresh(accountId).finally(() => this.refreshing.delete(accountId));
    this.refreshing.set(accountId, work);
    return work;
  }

  private async refresh(accountId: string): Promise<string> {
    const account = this.account(accountId);
    const provider = accountProvider(accountId);
    if (!account || !provider) throw new Error("That account is no longer connected.");
    const label = OAUTH_PROVIDERS[provider].label;
    if (account.status === "reauth") throw new ReauthRequiredError(`${account.email} needs to sign in again: open Settings → Accounts and connect it again.`);
    const client = this.clients[provider];
    if (!client) throw new Error(`${label} sign-in is not set up in this build.`);
    let tokens: TokenResponse;
    try {
      tokens = await postToken(this.fetcher, tokenEndpoint(provider, this.env), {
        grant_type: "refresh_token",
        refresh_token: account.refreshToken,
        client_id: client.clientId,
        ...(client.clientSecret ? { client_secret: client.clientSecret } : {}),
        ...(provider === "microsoft" ? { scope: OAUTH_PROVIDERS.microsoft.scopes.join(" ") } : {}),
      });
    } catch (error) {
      if (error instanceof OAuthError && (error.code === "invalid_grant" || error.code === "interaction_required")) {
        await this.mutate((current) => {
          const entry = Object.hasOwn(current, accountId) ? current[accountId] : undefined;
          if (!entry || entry.refreshToken !== account.refreshToken) return null;
          entry.status = "reauth";
          return current;
        }).catch(() => {});
        throw new ReauthRequiredError(`${label} signed ${account.email} out of Atomic. Open Settings → Accounts and connect it again.`);
      }
      throw error;
    }
    // Microsoft rotates refresh tokens on every use; losing the new one
    // would sign the account out once the old one lapses.
    if (tokens.refresh_token && tokens.refresh_token !== account.refreshToken) {
      const rotated = tokens.refresh_token;
      await this.mutate((current) => {
        const entry = Object.hasOwn(current, accountId) ? current[accountId] : undefined;
        if (!entry) return null;
        entry.refreshToken = rotated;
        delete entry.status;
        return current;
      });
    }
    const expiresIn = tokens.expires_in ?? 3600;
    this.accessTokens.set(accountId, { token: tokens.access_token, expiresAt: this.now() + expiresIn * 1000 - ACCESS_TOKEN_SKEW_MS });
    return tokens.access_token;
  }

  /** Stop every pending sign-in (server shutdown). */
  close(): void {
    for (const pending of this.sessions.values()) this.finish(pending, "cancelled");
  }
}

function publicAccount(id: string, account: StoredOAuthAccount): ConnectedAccount {
  const missing = missingFamilies(account.provider, account.scopes);
  return {
    id,
    provider: account.provider,
    email: account.email,
    ...(account.name ? { name: account.name } : {}),
    addedAt: account.addedAt,
    status: account.status === "reauth" ? "reauth" : "ok",
    ...(missing.length ? { missing } : {}),
  };
}
