// Phone-safe Marketplace settings. Never expose launch arguments, URLs or secrets.
import { MCP_FEATURED } from "../../shared/mcp-featured.ts";
import { CLAUDE_ACCOUNT_CONNECTORS } from "../../shared/claude-connectors.ts";
import { listMcpServers, parseStoredMcpServer } from "../mcp-registry.ts";
import { createMcpMarketplaceRoutes, type McpMarketplaceRouteDeps } from "./mcp-marketplace.ts";
import { createMcpPublicRegistry } from "../mcp-public-registry.ts";
import { type RouteHandler } from "./table.ts";

export function createRemoteMarketplaceRoutes(deps: McpMarketplaceRouteDeps & {
  claudeEnabled: () => boolean;
  setClaudeEnabled: (enabled: boolean) => void;
}) : RouteHandler {
  const addRoute = createMcpMarketplaceRoutes({ registry: createMcpPublicRegistry(), ...deps });
  const snapshot = () => ({
    featured: MCP_FEATURED.map(({ id, name, description, aliases, url }) => ({ id, name, description, aliases: aliases ?? [],
      added: listMcpServers(deps.current()).some(server => ("url" in server && server.url.replace(/\/$/, "") === url.replace(/\/$/, "")) ||
        ("args" in server && server.args.some(arg => arg.replace(/\/$/, "") === url.replace(/\/$/, "")))) })),
    claude: CLAUDE_ACCOUNT_CONNECTORS,
    claudeEnabled: deps.claudeEnabled(),
    servers: listMcpServers(deps.current()).map(({ name, enabled }) => ({ name, enabled })),
  });
  return async (context) => {
    const { req, res, path, method, auth, json, readBody } = context;
    const server = /^\/api\/marketplace\/servers\/([a-z][a-z0-9_-]{0,31})$/.exec(path);
    if (path !== "/api/marketplace/catalog" && path !== "/api/marketplace/preferences" && !server) return addRoute(context);
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req) || !auth.scopes.includes("admin")) return json(res, 403, { error: "Marketplace settings require an Administrator." });
    if (method === "GET" && path === "/api/marketplace/catalog") return json(res, 200, snapshot());
    if (method !== "PATCH" || path === "/api/marketplace/catalog") return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) return json(res, 415, { error: "content-type must be application/json" });
    const body = await readBody(req);
    const key = server ? "enabled" : "claudeEnabled";
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== 1 || typeof body[key] !== "boolean") {
      return json(res, 400, { error: `Only a ${key} boolean can be changed here.` });
    }
    if (deps.sessionExpired?.(auth)) return json(res, 401, { error: "This session has expired or was revoked." });
    if (!deps.lock()) return json(res, 409, { error: "Marketplace settings are already being updated." });
    try {
      if (!server) {
        deps.setClaudeEnabled(body.claudeEnabled);
      } else {
        const name = server[1];
        const current = deps.current();
        if (!Object.hasOwn(current, name)) return json(res, 404, { error: "Connection not found." });
        const parsed = parseStoredMcpServer(name, current[name]);
        if (!parsed.ok) return json(res, 400, { error: parsed.error });
        if (body.enabled) {
          const refusal = deps.policyRefusal(name, parsed.server);
          if (refusal) return json(res, 403, { error: refusal });
          const scan = await deps.threatScan?.(name, parsed.server as unknown as Record<string, unknown>);
          if (scan?.verdict === "block") return json(res, 422, { error: "Atomic blocked this connection. Review its safety findings on the computer." });
        }
        if (deps.sessionExpired?.(auth)) return json(res, 401, { error: "This session has expired or was revoked." });
        await deps.persist({ ...current, [name]: { ...parsed.server, enabled: body.enabled } });
      }
      return json(res, 200, snapshot());
    } finally { deps.unlock(); }
  };
}
