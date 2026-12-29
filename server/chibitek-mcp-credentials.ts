// Atomic's chieOS (Stiki) sign-in as the credential of chieOS's own MCP
// servers: Nexus, Mochii and every other listed platform
// (server/company-mcp-tenancy.ts isChieosServer).
//
// They all accept the person's Stiki access token as their bearer. So
// once someone signs in to Atomic with Chibitek (first-run setup or Settings,
// the same Electron-held session, electron/stiki-signin.mjs), every start of
// those servers carries that token: no second browser OAuth, and no way
// for the MCP sign-in to drift onto a different or expired Stiki account.
//
//   - A bridged entry (mcp-remote, the default) gets
//     `--header Authorization:Bearer ${ATOMIC_STIKI_ACCESS_TOKEN}` on argv and
//     the token itself only in its environment (mcp-remote expands the
//     placeholder), plus ATOMIC_MCP_NO_BROWSER=1: a refused token exits 77
//     instead of opening a sign-in page.
//   - A remote (url) entry gets an Authorization header.
//   - An entry that brings its own Authorization is the person's: untouched.
//
// The token is held in memory only, refreshed before it expires, and a turn
// reads it synchronously (`current()`). A token a server refuses asks Electron
// main for a refresh right away (`refreshAfterRejection()`); only when that
// yields nothing new does the usual sign-in back-off apply.
import { isChibitekMochii, isChibitekNexus, isChieosServer, CHIBITEK_DEFAULT_MCP_SERVERS } from "./company-mcp-tenancy.ts";
import type { McpServerSpec } from "./contracts.ts";
import { MCP_NO_BROWSER_ENV, mcpRemoteTarget } from "./mcp-remote-bridge.ts";
import { onStikiSessionChange, type StikiIdentity, type StikiSessionSource } from "./stiki-session.ts";

/** The bridge's environment variable that holds the token. */
export const STIKI_BEARER_ENV = "ATOMIC_STIKI_ACCESS_TOKEN";
/** The `--header` value: a placeholder, never the token itself. */
export const STIKI_BEARER_HEADER_ARG = `Authorization:Bearer \${${STIKI_BEARER_ENV}}`;

/** A token with less than this left is not handed to a new start. */
const MIN_VALID_MS = 60_000;
/** Look again this long before the held token expires. */
const RESYNC_BEFORE_MS = 6 * 60_000;
/** And at least this often, so a refresh main did on its own is picked up. */
const MAX_RESYNC_MS = 15 * 60_000;
const MIN_RESYNC_MS = 30_000;
/** One forced refresh per this long, however many starts were refused. */
const REJECTION_REFRESH_MS = 60_000;
/** Without a readable `exp`, treat a token as good for this long. */
const UNKNOWN_EXPIRY_MS = 10 * 60_000;

export interface ChibitekMcpCredential {
  token: string;
  expiresAt: number;
  identity: StikiIdentity;
}

function isAuthorizationHeaderArg(value: unknown): boolean {
  return typeof value === "string" && /^\s*authorization\s*:/i.test(value);
}

/** Does this bridge's own argv already carry an Authorization header? */
function bridgeHasOwnAuthorization(extraArgs: string[]): boolean {
  return extraArgs.some((arg, index) =>
    arg === "--header-file" || (arg === "--header" && isAuthorizationHeaderArg(extraArgs[index + 1]) && extraArgs[index + 1] !== STIKI_BEARER_HEADER_ARG));
}

/** Is this one of Chibitek's MCP servers with no credential of its own, so
 * the Chibitek sign-in should sign it in? */
export function takesStikiCredential(spec: McpServerSpec | undefined): boolean {
  if (!spec) return false;
  if ("url" in spec) return isChieosServer(spec) && !Object.keys(spec.headers ?? {}).some((name) => name.toLowerCase() === "authorization");
  const target = mcpRemoteTarget(spec);
  // The address the bridge connects to, not another one on its command line;
  // and never some other program that happens to name a chieOS address.
  if (!target || !isChieosServer({ url: target.url })) return false;
  return !bridgeHasOwnAuthorization(target.extraArgs);
}

/** The spec to start with the person's Stiki token; anything that does not
 * take it comes back unchanged (the same object). */
export function withStikiCredential<T extends McpServerSpec>(spec: T, token: string): T {
  if (!token || !takesStikiCredential(spec)) return spec;
  if ("url" in spec) return { ...spec, headers: { ...spec.headers, Authorization: `Bearer ${token}` } };
  const args = spec.args.includes(STIKI_BEARER_HEADER_ARG) ? [...spec.args] : [...spec.args, "--header", STIKI_BEARER_HEADER_ARG];
  return { ...spec, args, env: { ...spec.env, [STIKI_BEARER_ENV]: token, [MCP_NO_BROWSER_ENV]: "1" } };
}

/** The token's own `exp`, in ms, read only to know when to look again.
 * Nothing is decided from it: the servers verify the token. */
export function stikiTokenExpiry(token: string): number | null {
  const payload = token.split(".")[1];
  if (!payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof claims.exp === "number" && Number.isFinite(claims.exp) ? Math.floor(claims.exp * 1000) : null;
  } catch {
    return null;
  }
}

/** The Chibitek MCP defaults a config lacks (by name or by URL). */
export function missingChibitekMcpDefaults(servers: Record<string, unknown> | undefined): Array<(typeof CHIBITEK_DEFAULT_MCP_SERVERS)[number]> {
  const entries = Object.entries(servers ?? {});
  return CHIBITEK_DEFAULT_MCP_SERVERS.filter((server) => {
    if (entries.some(([name]) => name === server.name)) return false;
    return !entries.some(([, entry]) => (server.name === "nexus" ? isChibitekNexus(entry) : isChibitekMochii(entry)));
  });
}

export interface ChibitekMcpCredentialsDeps {
  session: () => StikiSessionSource;
  /** Called after the held credential changed: a new token, a different
   * person, or signed out. `switched` is true when the person changed. */
  onChange?: (credential: ChibitekMcpCredential | null, switched: boolean) => void;
  now?: () => number;
  log?: (message: string) => void;
}

const sameCredential = (a: ChibitekMcpCredential | null, b: ChibitekMcpCredential | null) =>
  a === b || (!!a && !!b && a.token === b.token && a.identity.userId === b.identity.userId);

export class ChibitekMcpCredentials {
  private held: ChibitekMcpCredential | null = null;
  private syncing: Promise<ChibitekMcpCredential | null> | null = null;
  private syncAgain: Promise<ChibitekMcpCredential | null> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private lastRejectionRefresh = Number.NEGATIVE_INFINITY;
  private stopListening: (() => void) | null = null;
  private readonly deps: ChibitekMcpCredentialsDeps;
  private readonly now: () => number;

  constructor(deps: ChibitekMcpCredentialsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** Follow the sign-in: look now, on every sign-in change, and before the
   * held token expires. */
  start(): void {
    if (this.stopListening) return;
    this.stopListening = onStikiSessionChange(() => void this.sync());
    void this.sync();
  }

  stop(): void {
    this.stopListening?.();
    this.stopListening = null;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The credential a start may use now, or null (signed out, or no token
   * with time left). Synchronous: turns are assembled without waiting. */
  current(): ChibitekMcpCredential | null {
    const held = this.held;
    if (!held) return null;
    if (held.expiresAt - this.now() <= MIN_VALID_MS) {
      void this.sync();
      return null;
    }
    const signedIn = this.deps.session().identity();
    if (!signedIn || signedIn.userId !== held.identity.userId) {
      void this.sync();
      return null;
    }
    return held;
  }

  /** Read the session again (it refreshes a token close to expiry). A call
   * while a read is running reads once more after it, so a sign-in change
   * that lands mid-read is never answered with what was read before it. */
  sync(): Promise<ChibitekMcpCredential | null> {
    if (this.syncing) {
      this.syncAgain ??= this.syncing.then(() => {
        this.syncAgain = null;
        return this.sync();
      });
      return this.syncAgain;
    }
    this.syncing = this.read(false).finally(() => {
      this.syncing = null;
    });
    return this.syncing;
  }

  /** A server refused the held token: ask for a fresh one now. True when a
   * different token came back, so the refused start is worth retrying at
   * once; false means the usual back-off should apply. */
  async refreshAfterRejection(): Promise<boolean> {
    const before = this.held?.token ?? null;
    if (this.now() - this.lastRejectionRefresh < REJECTION_REFRESH_MS) {
      await this.syncing;
      return Boolean(this.held && this.held.token !== before);
    }
    this.lastRejectionRefresh = this.now();
    this.deps.log?.("a Chibitek MCP server refused the Chibitek sign-in; refreshing it");
    const next = await this.read(true);
    return Boolean(next && next.token !== before);
  }

  private async read(force: boolean): Promise<ChibitekMcpCredential | null> {
    const session = this.deps.session();
    let token: string | null = null;
    try {
      token = force && session.refresh ? await session.refresh() : await session.accessToken();
    } catch {
      token = null;
    }
    const identity = session.identity();
    const next: ChibitekMcpCredential | null = token && identity
      ? { token, identity, expiresAt: stikiTokenExpiry(token) ?? this.now() + UNKNOWN_EXPIRY_MS }
      : null;
    const before = this.held;
    this.held = next;
    this.schedule();
    if (!sameCredential(before, next)) {
      const switched = (before?.identity.userId ?? null) !== (next?.identity.userId ?? null);
      try {
        this.deps.onChange?.(next, switched);
      } catch (error) {
        this.deps.log?.(`Chibitek MCP sign-in listener failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    return next;
  }

  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.held || !this.stopListening) return;
    const untilResync = this.held.expiresAt - RESYNC_BEFORE_MS - this.now();
    const wait = Math.min(MAX_RESYNC_MS, Math.max(MIN_RESYNC_MS, untilResync));
    this.timer = setTimeout(() => void this.sync(), wait);
    this.timer.unref?.();
  }
}
