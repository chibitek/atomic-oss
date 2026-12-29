// Settings > Permissions over HTTP (docs/chibitek/permissions.md):
//
//   GET /api/permissions   -> { settings, loadError, desktopConfirmation }
//   PUT /api/permissions   { version, rules, localExecution } -> { settings }
//
// Admin scope by path (request-auth.ts requiredScope). Only an Administrator
// (the desktop owner or an admin session) may save, never a bot's token, and
// this route only ever tightens: a change that lets bots do more without
// asking is refused with code "needs-desktop-confirmation" and goes through
// the desktop app's private bridge instead (permission-settings-store.ts).
import type { IncomingMessage } from "node:http";

import type { RequestAuth } from "../request-auth.ts";
import type { PermissionSettingsStore } from "../permission-settings-store.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface PermissionsRouteDeps {
  store: PermissionSettingsStore;
  fromBot(req: IncomingMessage): boolean;
  /** Whether the desktop app's private bridge is attached (Electron's
   * utility process), so a loosening change can be confirmed at all. */
  desktopBridge(): boolean;
}

const desktopOwner = (auth: RequestAuth) => auth.kind === "loopback" && auth.trust !== "service";
const administrator = (auth: RequestAuth) => (desktopOwner(auth) || auth.kind === "session") && auth.scopes.includes("admin");

export function createPermissionsRoutes(deps: PermissionsRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/permissions") return PASS;
    if (method === "GET") {
      res.setHeader("cache-control", "private, no-store");
      return json(res, 200, { settings: deps.store.get(), loadError: deps.store.loadError, desktopConfirmation: deps.desktopBridge() });
    }
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot change permissions" });
    if (!administrator(auth)) return json(res, 403, { error: "Only an Administrator can change permissions" });
    const outcome = deps.store.save(await readBody(req, 200_000), false);
    if (!outcome.ok) return json(res, outcome.status, { error: outcome.error, ...(outcome.code ? { code: outcome.code } : {}) });
    return json(res, 200, { settings: outcome.settings });
  };
}
