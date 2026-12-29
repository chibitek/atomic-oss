import type { NexusRelayStatus } from "../../shared/nexus-relay.ts";
import { relaySendInputSchema, type NexusRelayClient } from "../nexus-relay/index.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface NexusRelayRouteDeps {
  status: () => NexusRelayStatus;
  triggerWake: () => Promise<void>;
  send: NexusRelayClient["send"];
}

export function createNexusRelayRoutes(deps: NexusRelayRouteDeps): RouteHandler {
  return async ({ req, res, url, auth, json, readBody }) => {
    if (url.pathname === "/api/nexus-relay/status" && req.method === "GET") {
      json(res, 200, deps.status());
      return;
    }

    if (url.pathname === "/api/nexus-relay/wake" && req.method === "POST") {
      void deps.triggerWake();
      json(res, 200, { ok: true, status: deps.status() });
      return;
    }

    if (url.pathname === "/api/nexus-relay/send" && req.method === "POST") {
      if (!auth.scopes.includes("admin")) {
        json(res, 403, { error: "Relay send requires workspace owner access" });
        return;
      }
      const body = await readBody(req);
      const parsed = relaySendInputSchema.safeParse(body);
      if (!parsed.success) {
        json(res, 400, { error: "Invalid relay_send payload", issues: parsed.error.issues });
        return;
      }
      try {
        const result = await deps.send(parsed.data);
        json(res, 200, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        json(res, 502, { error: message });
      }
      return;
    }

    return PASS;
  };
}
