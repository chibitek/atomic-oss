// Settings → Accounts: Google and Microsoft accounts Atomic signs in to itself.
//   GET    /api/accounts                   providers (configured or not) and connected accounts
//   POST   /api/accounts/connect           { provider, families?, accountId? } → a sign-in session with the consent URL
//                                          (families: Google tool families to turn on, asked for on their own;
//                                           accountId: the connected account they are for)
//   GET    /api/accounts/connect/:id       that session's progress (the UI polls it)
//   DELETE /api/accounts/connect/:id       cancel it
//   POST   /api/accounts/apple/families    { family } → ask macOS for one Apple family and turn it on
//   POST   /api/accounts/apple/sign-in     { appleId, password } → where there is no Mac helper: check an app-specific
//                                          password with iCloud and keep it
//   DELETE /api/accounts/:accountId        forget an account and take it off every bot
// Admin-scoped (request-auth.ts does not open these to clients) and refused
// to a bot's internal capability. No response ever carries a token.
import type { IncomingMessage } from "node:http";

import { ACCOUNT_ID, APPLE_ACCOUNT_ID, incrementalFamilies, isAccountToolFamily, isOAuthProviderId, type AccountToolFamily, type AccountsProviderStatus, type AccountsStatus } from "../../shared/oauth-providers.ts";
import type { RequestAuth } from "../request-auth.ts";
import { OAuthError, type OAuthAccounts } from "../oauth-accounts.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface AccountRouteDeps {
  accounts: Pick<OAuthAccounts, "status" | "startConnect" | "connectSession" | "cancelConnect" | "remove">;
  /** Take a removed account off every bot that was allowed to use it. */
  removedFromBots: (accountId: string) => void;
  /** The workspace account-grant policy (server/config.ts), reported with the
   * status so a bot's Access card can show effective access. */
  grantPolicy: () => "opt-in" | "all-company-bots";
  fromBot?: (req: IncomingMessage) => boolean;
  sessionExpired?: (auth: RequestAuth) => boolean;
  /** The Apple account on this Mac (index.ts); absent where it cannot exist. */
  apple?: {
    status(): AccountsProviderStatus;
    /** Ask macOS for the family; on yes, turn it on. Resolves to an error
     * sentence when macOS said no or the helper could not ask. */
    turnOn(family: AccountToolFamily): Promise<string | null>;
    /** Sign in to iCloud with an app-specific password; resolves to why not. */
    signIn?(appleId: string, password: string): Promise<string | null>;
    /** Forget the record. False when there was none. */
    remove(): boolean;
  };
}

const SESSION_PATH = /^\/api\/accounts\/connect\/([0-9a-f-]{36})$/;
const ACCOUNT_PATH = /^\/api\/accounts\/([^/]+)$/;

export function createAccountRoutes(deps: AccountRouteDeps): RouteHandler {
  const status = (): AccountsStatus & { botGrant: "opt-in" | "all-company-bots" } => {
    const oauth = deps.accounts.status();
    return { ...oauth, providers: deps.apple ? [...oauth.providers, deps.apple.status()] : oauth.providers, botGrant: deps.grantPolicy() };
  };
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/accounts" && !path.startsWith("/api/accounts/")) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot manage accounts." });
    if (method !== "GET" && deps.sessionExpired?.(auth)) {
      return json(res, 401, { error: "unauthorized: this session has expired or was revoked" });
    }

    if (path === "/api/accounts") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, status());
    }

    if (path === "/api/accounts/apple/families") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.apple) return json(res, 404, { error: "Apple data is not available on this computer." });
      const body = (await readBody(req).catch(() => null)) as { family?: unknown } | null;
      if (!isAccountToolFamily("apple", body?.family)) return json(res, 400, { error: "family must be an Apple family" });
      const refused = await deps.apple.turnOn(body.family);
      if (refused) return json(res, 409, { error: refused });
      return json(res, 200, status());
    }

    if (path === "/api/accounts/apple/sign-in") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.apple?.signIn) return json(res, 404, { error: "This computer uses the Mac's own calendars, so there is nothing to sign in to." });
      // JSON only, so a form posted from another page cannot sign in here.
      if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return json(res, 415, { error: "content-type must be application/json" });
      const body = (await readBody(req).catch(() => null)) as { appleId?: unknown; password?: unknown } | null;
      if (typeof body?.appleId !== "string" || typeof body.password !== "string" || body.appleId.length > 320 || body.password.length > 256) {
        return json(res, 400, { error: "An Apple ID and an app-specific password are needed." });
      }
      const refused = await deps.apple.signIn(body.appleId, body.password);
      if (refused) return json(res, 409, { error: refused });
      return json(res, 200, status());
    }

    if (path === "/api/accounts/connect") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = (await readBody(req).catch(() => null)) as { provider?: unknown; families?: unknown; accountId?: unknown } | null;
      if (!isOAuthProviderId(body?.provider)) return json(res, 400, { error: "provider must be google or microsoft" });
      const provider = body.provider;
      let families: AccountToolFamily[] = incrementalFamilies(provider);
      if (body.families !== undefined) {
        if (!Array.isArray(body.families) || body.families.length > 8 || !body.families.every((family) => isAccountToolFamily(provider, family))) {
          return json(res, 400, { error: "families must list this provider's tool families" });
        }
        families = body.families as AccountToolFamily[];
      }
      if (body.accountId !== undefined && (typeof body.accountId !== "string" || !ACCOUNT_ID.test(body.accountId))) {
        return json(res, 400, { error: "invalid account id" });
      }
      try {
        return json(res, 201, await deps.accounts.startConnect(provider, {
          families,
          ...(typeof body.accountId === "string" ? { accountId: body.accountId } : {}),
        }));
      } catch (error) {
        if (error instanceof OAuthError) {
          const status = error.code === "not_configured" ? 409 : error.code === "no_such_account" ? 404 : 503;
          return json(res, status, { error: error.message, code: error.code });
        }
        throw error;
      }
    }

    const session = SESSION_PATH.exec(path);
    if (session) {
      if (method === "GET") {
        const found = deps.accounts.connectSession(session[1]!);
        return found ? json(res, 200, found) : json(res, 404, { error: "no such sign-in" });
      }
      if (method === "DELETE") {
        const cancelled = deps.accounts.cancelConnect(session[1]!);
        return cancelled ? json(res, 200, cancelled) : json(res, 404, { error: "no such sign-in" });
      }
      return json(res, 405, { error: "method not allowed" });
    }

    const account = ACCOUNT_PATH.exec(path);
    if (account) {
      if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      let accountId: string;
      try {
        accountId = decodeURIComponent(account[1]!);
      } catch {
        return json(res, 400, { error: "invalid account id" });
      }
      if (!ACCOUNT_ID.test(accountId)) return json(res, 400, { error: "invalid account id" });
      const removed = accountId === APPLE_ACCOUNT_ID ? deps.apple?.remove() ?? false : await deps.accounts.remove(accountId);
      if (!removed) return json(res, 404, { error: "no such account" });
      deps.removedFromBots(accountId);
      return json(res, 200, status());
    }
    return PASS;
  };
}
