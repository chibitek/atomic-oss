// Subscription bots (shared/subscription-bots.ts, server/subscription-bots.ts)
// and each Claude bot's "Connected via Claude" list:
//   GET /api/subscription-bots                 every subscription bot and its account's state
//   GET /api/bots/:id/claude-connectors        the bot's claude.ai connectors (?fresh=1 lists again)
//   PUT /api/bots/:id/claude-connectors        { enabled?: boolean, off?: string[] }
// Admin scope (not in CLIENT_ALLOW), refused to a bot's capability token.
// Subscription bots are made by the server when an account signs in; there
// is no route that makes one, and none that sets `subscription`.
import type { IncomingMessage } from "node:http";

import type { BotClaudeConnectorsView, SubscriptionBotsView } from "../../shared/subscription-bots.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface SubscriptionBotRouteDeps {
  view: () => SubscriptionBotsView;
  /** The bot, when it exists and this person may see it. */
  exists: (botId: string) => boolean;
  connectors: (botId: string, fresh: boolean) => Promise<BotClaudeConnectorsView>;
  setConnectors: (botId: string, patch: { enabled?: boolean; off?: string[] }) => void;
  fromBot?: (req: IncomingMessage) => boolean;
}

const CONNECTORS = /^\/api\/bots\/([\w-]+)\/claude-connectors$/;
const MAX_OFF = 200;

/** The PUT body, checked; an error sentence when it is not one. */
export function parseConnectorsPatch(body: unknown): { ok: true; patch: { enabled?: boolean; off?: string[] } } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, error: "Send a JSON object." };
  const raw = body as Record<string, unknown>;
  const extra = Object.keys(raw).find((key) => key !== "enabled" && key !== "off");
  if (extra) return { ok: false, error: `unsupported field: ${extra}` };
  if (raw.enabled !== undefined && typeof raw.enabled !== "boolean") return { ok: false, error: "enabled must be true or false" };
  if (raw.off !== undefined && (!Array.isArray(raw.off) || raw.off.length > MAX_OFF ||
    raw.off.some((name) => typeof name !== "string" || !name.trim() || name.length > 120 || /[\r\n]/.test(name)))) {
    return { ok: false, error: "off must be a list of connector names" };
  }
  return {
    ok: true,
    patch: {
      ...(raw.enabled !== undefined ? { enabled: raw.enabled as boolean } : {}),
      ...(raw.off !== undefined ? { off: [...new Set((raw.off as string[]).map((name) => name.trim()))] } : {}),
    },
  };
}

export function createSubscriptionBotRoutes(deps: SubscriptionBotRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, json, readBody }) => {
    const connectors = CONNECTORS.exec(path);
    if (path !== "/api/subscription-bots" && !connectors) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot read or change account connectors." });

    if (path === "/api/subscription-bots") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, deps.view());
    }

    const botId = connectors![1]!;
    if (!deps.exists(botId)) return json(res, 404, { error: "no such bot" });
    if (method === "GET") return json(res, 200, await deps.connectors(botId, url.searchParams.get("fresh") === "1"));
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
      return json(res, 415, { error: "content-type must be application/json" });
    }
    const parsed = parseConnectorsPatch(await readBody(req, 32_000));
    if (!parsed.ok) return json(res, 400, { error: parsed.error });
    deps.setConnectors(botId, parsed.patch);
    return json(res, 200, await deps.connectors(botId, false));
  };
}
