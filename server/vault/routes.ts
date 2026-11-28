import type { IncomingMessage } from "node:http";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "../routes/table.ts";
import { VaultCsvError, vaultLoginsFromCsv } from "../../shared/vault-csv.ts";
import { VaultError, type VaultStore } from "./store.ts";

/** The owner is supplied by the authenticated host, never from request JSON.
 * Authorization runs on reads too, and is checked again after reading a body. */
export function createVaultRoutes(deps: {
  store: () => VaultStore | null;
  owner: (req: IncomingMessage, auth: RequestAuth) => string | null;
}): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/vault" && !path.startsWith("/api/vault/")) return PASS;
    res.setHeader("cache-control", "no-store");
    const ownerId = deps.owner(req, auth);
    if (!ownerId) return json(res, 403, { error: "Only the Vault owner can manage saved items." });
    const store = deps.store();
    if (!store) return json(res, 503, { error: "Vault encryption is unavailable. Unlock the secure store and try again." });
    if (path === "/api/vault/import") {
      if (method !== "POST") return json(res, 405, { error: "Method not allowed." });
      const body = await readBody(req, 8_000_000).catch(() => null) as { csv?: unknown; group?: unknown } | null;
      if (deps.owner(req, auth) !== ownerId || deps.store() !== store) return json(res, 403, { error: "Vault access changed. Try again." });
      if (typeof body?.csv !== "string") return json(res, 400, { error: "Choose a CSV file exported from your password manager." });
      try {
        const { logins, apiKeys, skipped, needAddress } = vaultLoginsFromCsv(body.csv, typeof body.group === "string" && body.group ? body.group : undefined);
        return json(res, 200, { ...store.importLogins(ownerId, [...logins, ...apiKeys]), skipped, needAddress });
      } catch (error) {
        // Neither message echoes anything from a row.
        if (error instanceof VaultError || error instanceof VaultCsvError) return json(res, 400, { error: error.message });
        return json(res, 503, { error: "Vault could not complete the request." });
      }
    }
    if (path === "/api/vault/allow-all-bots") {
      if (method !== "POST") return json(res, 405, { error: "Method not allowed." });
      try { return json(res, 200, { changed: store.allowAllBots(ownerId) }); }
      catch (error) {
        if (error instanceof VaultError) return json(res, 400, { error: error.message });
        return json(res, 503, { error: "Vault could not complete the request." });
      }
    }
    const item = /^\/api\/vault\/([0-9a-f-]{36})$/.exec(path);
    if (path !== "/api/vault" && !item) return json(res, 404, { error: "Vault item is unavailable." });
    if (!(path === "/api/vault" ? ["GET", "POST"] : ["PUT", "DELETE"]).includes(method)) return json(res, 405, { error: "Method not allowed." });
    try {
      if (method === "GET") return json(res, 200, { items: store.list(ownerId) });
      const body = method === "DELETE" ? undefined : await readBody(req).catch(() => null);
      if (deps.owner(req, auth) !== ownerId || deps.store() !== store) return json(res, 403, { error: "Vault access changed. Try again." });
      if (method === "POST") return json(res, 201, { item: store.create(ownerId, body) });
      if (method === "PUT" && item) return json(res, 200, { item: store.update(ownerId, item[1]!, body) });
      if (method === "DELETE" && item) {
        store.remove(ownerId, item[1]!);
        return json(res, 200, { removed: true });
      }
    } catch (error) {
      // No raw parser, filesystem, crypto or browser error crosses this route.
      if (error instanceof VaultError) return json(res, 400, { error: error.message });
      return json(res, 503, { error: "Vault could not complete the request." });
    }
  };
}
