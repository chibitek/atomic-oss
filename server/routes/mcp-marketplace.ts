// MCP Marketplace (Settings > Marketplace), see server/mcp-featured-add.ts:
//   POST /api/mcp/registry/add   { id: "featured:<id>" }
// Only Atomic's featured, vendor-run servers can be added here; anything
// else is refused, because a community server's data handling is unknown.
// Admin-scoped like every route request-auth.ts does not open to clients, and
// refused to a bot's internal capability token. An added server is saved
// switched off through the same parse, policy and persistence as
// POST /api/mcp/servers. Before it is saved, Atomic's threat scan reads its
// definition; a block verdict stops the add unless the body says
// overrideThreatScan: true.
import type { IncomingMessage } from "node:http";

import { THREAT_BLOCK_CODE, type ThreatScanResult } from "../../shared/threat-scan.ts";
import type { RequestAuth } from "../request-auth.ts";
import { featuredMcpServer, planFeaturedAdd } from "../mcp-featured-add.ts";
import { MAX_MCP_SERVERS, parseMcpServerMutation } from "../mcp-registry.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface McpMarketplaceRouteDeps {
  /** config.json `mcpServers` as it is now */
  current: () => Record<string, unknown>;
  persist: (next: Record<string, unknown>) => Promise<void> | void;
  /** An organisation policy refusal for this server, if any. */
  policyRefusal: (name: string, server: object) => string | undefined;
  /** The same body GET /api/mcp/servers answers with. */
  listing: () => Record<string, unknown>;
  /** Take the shared MCP config lock; false when another change holds it. */
  lock: () => boolean;
  unlock: () => void;
  /** The request carries a bot's internal capability token. */
  fromBot?: (req: IncomingMessage) => boolean;
  /** A session that expired or was revoked mid-request. */
  sessionExpired?: (auth: RequestAuth) => boolean;
  /** Atomic's threat scan of a server about to be added; absent while the
   * GitHub threat review add-on is off. */
  threatScan?: (name: string, server: Record<string, unknown>) => Promise<ThreatScanResult | null>;
}

export function createMcpMarketplaceRoutes(deps: McpMarketplaceRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/mcp/registry/add") return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot add MCP servers." });
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    const body = await readBody(req);
    const id = typeof body?.id === "string" ? body.id.trim().slice(0, 300) : "";
    if (!id) return json(res, 400, { error: "Choose a server to add." });
    const featured = id.startsWith("featured:") ? featuredMcpServer(id.slice("featured:".length)) : undefined;
    if (!featured) {
      return json(res, 404, { error: "Only official Marketplace servers can be added here. Add other servers by hand under MCP servers." });
    }

    if (!deps.lock()) return json(res, 409, { error: "MCP servers are already being updated." });
    try {
      if (deps.sessionExpired?.(auth)) {
        return json(res, 401, { error: "unauthorized: this session has expired or was revoked" });
      }
      const current = deps.current();
      if (Object.keys(current).length >= MAX_MCP_SERVERS) {
        return json(res, 400, { error: `You can add at most ${MAX_MCP_SERVERS} MCP servers.` });
      }
      const taken = (name: string) => Object.hasOwn(current, name);
      const plan = planFeaturedAdd(featured, taken);
      const parsed = parseMcpServerMutation(plan.name, plan.entry);
      if (!parsed.ok) return json(res, 400, { error: parsed.error });
      const refusal = deps.policyRefusal(plan.name, parsed.server);
      if (refusal) return json(res, 403, { error: refusal, code: "managed_policy" });
      const threatScan = deps.threatScan ? await deps.threatScan(plan.name, parsed.server as unknown as Record<string, unknown>) : null;
      if (threatScan?.verdict === "block" && body?.overrideThreatScan !== true) {
        return json(res, 422, {
          error: `Atomic's threat scan blocked ${plan.name}. Read the findings, then add it anyway only if you trust it.`,
          code: THREAT_BLOCK_CODE,
          threatScan,
        });
      }
      await deps.persist({ ...current, [plan.name]: parsed.server });
      return json(res, 201, { ...deps.listing(), added: plan.name, kind: "remote", oauth: true, ...(threatScan && threatScan.verdict !== "clean" ? { threatScan } : {}) });
    } finally {
      deps.unlock();
    }
  };
}
