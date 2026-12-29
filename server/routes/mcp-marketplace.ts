// MCP Marketplace (Settings > Marketplace), see server/mcp-featured-add.ts
// and server/mcp-public-registry.ts:
//   GET  /api/mcp/registry?search=&cursor=   one page of the public MCP Registry
//   POST /api/mcp/registry/add               { id: "featured:<id>" | "<registry name>", values?, overrideThreatScan? }
// Featured entries are Atomic's verified, vendor-run servers. Registry
// entries are Community: published by their authors to the public registry
// (registry.modelcontextprotocol.io), labelled as such in the UI, and never
// verified by Atomic. Both kinds are added the same careful way: saved
// switched off through the same parse, organisation policy check and
// persistence as POST /api/mcp/servers, and Atomic's threat scan reads the
// definition first; a block verdict stops the add unless the body says
// overrideThreatScan: true. Admin-scoped like every route request-auth.ts
// does not open to clients, and refused to a bot's internal capability token.
import type { IncomingMessage } from "node:http";

import { THREAT_BLOCK_CODE, type ThreatScanResult } from "../../shared/threat-scan.ts";
import type { RequestAuth } from "../request-auth.ts";
import { featuredMcpServer, planFeaturedAdd } from "../mcp-featured-add.ts";
import {
  planRegistryAdd,
  RegistryUnavailableError,
  type McpPublicRegistry,
  type RegistryInstallKind,
} from "../mcp-public-registry.ts";
import { MAX_MCP_SERVERS, parseMcpServerMutation } from "../mcp-registry.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface McpMarketplaceRouteDeps {
  /** Public MCP Registry client; absent in tests that only add featured servers. */
  registry?: McpPublicRegistry;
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
  /** Get what this kind of server runs on (uv for PyPI, Docker for an image);
   * throws a sentence for the person when this computer cannot run it. */
  prepare?: (kind: RegistryInstallKind) => Promise<void>;
  /** Atomic's threat scan of a server about to be added; absent while the
   * GitHub threat review add-on is off. */
  threatScan?: (name: string, server: Record<string, unknown>) => Promise<ThreatScanResult | null>;
}

export function createMcpMarketplaceRoutes(deps: McpMarketplaceRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (path !== "/api/mcp/registry" && path !== "/api/mcp/registry/add") return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot browse or add MCP servers." });

    if (path === "/api/mcp/registry") {
      if (!deps.registry) return PASS;
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      try {
        const page = await deps.registry.search({
          search: url.searchParams.get("search") ?? undefined,
          cursor: url.searchParams.get("cursor") ?? undefined,
        });
        return json(res, 200, page);
      } catch (error) {
        if (error instanceof RegistryUnavailableError) return json(res, 503, { error: error.message, offline: true });
        throw error;
      }
    }

    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    const body = await readBody(req);
    const id = typeof body?.id === "string" ? body.id.trim().slice(0, 300) : "";
    if (!id) return json(res, 400, { error: "Choose a server to add." });

    let featured = id.startsWith("featured:") ? featuredMcpServer(id.slice("featured:".length)) : undefined;
    if (id.startsWith("featured:") && !featured) {
      return json(res, 404, { error: "That server is not in the featured list." });
    }
    let plan: { name: string; entry: Record<string, unknown>; kind: string; oauth: boolean } | undefined;
    if (!featured) {
      if (!deps.registry) {
        return json(res, 404, { error: "Only official Marketplace servers can be added here. Add other servers by hand under MCP servers." });
      }
      let server;
      try {
        server = await deps.registry.get(id);
      } catch (error) {
        if (error instanceof RegistryUnavailableError) return json(res, 503, { error: error.message, offline: true });
        throw error;
      }
      if (!server) return json(res, 404, { error: "That server is no longer in the MCP Registry." });
      // A featured service found through the registry is added the featured way.
      if (server.featured && server.install === "remote" && server.inputs.length === 0) {
        featured = featuredMcpServer(server.featured);
      } else {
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
          const registryPlan = planRegistryAdd(server, body?.values, taken);
          if (!registryPlan.ok) {
            return json(res, registryPlan.status, {
              error: registryPlan.error,
              ...(registryPlan.code ? { code: registryPlan.code } : {}),
              ...(registryPlan.inputs ? { inputs: registryPlan.inputs } : {}),
            });
          }
          plan = registryPlan;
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
          try {
            await deps.prepare?.(registryPlan.kind);
          } catch (error) {
            return json(res, 409, { error: error instanceof Error ? error.message : String(error), code: "missing_runtime" });
          }
          await deps.persist({ ...deps.current(), [plan.name]: parsed.server });
          return json(res, 201, { ...deps.listing(), added: plan.name, kind: plan.kind, oauth: plan.oauth, ...(threatScan && threatScan.verdict !== "clean" ? { threatScan } : {}) });
        } finally {
          deps.unlock();
        }
      }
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
      const featuredPlan = planFeaturedAdd(featured!, taken);
      const parsed = parseMcpServerMutation(featuredPlan.name, featuredPlan.entry);
      if (!parsed.ok) return json(res, 400, { error: parsed.error });
      const refusal = deps.policyRefusal(featuredPlan.name, parsed.server);
      if (refusal) return json(res, 403, { error: refusal, code: "managed_policy" });
      const threatScan = deps.threatScan ? await deps.threatScan(featuredPlan.name, parsed.server as unknown as Record<string, unknown>) : null;
      if (threatScan?.verdict === "block" && body?.overrideThreatScan !== true) {
        return json(res, 422, {
          error: `Atomic's threat scan blocked ${featuredPlan.name}. Read the findings, then add it anyway only if you trust it.`,
          code: THREAT_BLOCK_CODE,
          threatScan,
        });
      }
      await deps.persist({ ...current, [featuredPlan.name]: parsed.server });
      return json(res, 201, { ...deps.listing(), added: featuredPlan.name, kind: "remote", oauth: true, ...(threatScan && threatScan.verdict !== "clean" ? { threatScan } : {}) });
    } finally {
      deps.unlock();
    }
  };
}
