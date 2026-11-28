// Settings → General → Primary Bot (Chibi) (server/primary-bot.ts).
//   GET  /api/primary-bot          settings, recent sweeps, whether one is running, the intro flag
//   PUT  /api/primary-bot          { enabled?, intervalMinutes?, quietHours?, waitingMinutes? }
//   POST /api/primary-bot/sweep    "Run a sweep now"; answers when it is done, or after a short wait
//   POST /api/primary-bot/intro    the one-time intro card was dismissed (once per install)
//   POST /api/primary-bot/move     { botId }: move that bot into Chibi (its name and look are not kept)
// Chibi is the only Primary Bot: a request that names another one is refused.
// Ordinary settings (admin scope by path), but never from a bot: a request
// that presents a bot's internal capability token is refused.
import type { IncomingMessage } from "node:http";

import { PRIMARY_BOT_LOCKED, type PrimaryBotSweepRecord, type PrimaryBotView } from "../../shared/primary-bot.ts";
import type { MoveOutcome } from "../move-into-chibi.ts";
import { settingsPatchError } from "../primary-bot.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface PrimaryBotRouteDeps {
  view(): PrimaryBotView;
  update(patch: Record<string, unknown>): void;
  /** Start a sweep (or join the running one). Null when Primary Bot is off
   * or there is no Chibi. */
  sweep(): Promise<PrimaryBotSweepRecord | null>;
  markIntroSeen(): void;
  /** "Move into Chibi" (server/move-into-chibi.ts). */
  moveIntoChibi(botId: string): MoveOutcome;
  enabled(): boolean;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
  /** How long "Run a sweep now" waits for the sweep before answering. */
  waitMs?: number;
}

export function createPrimaryBotRoutes(deps: PrimaryBotRouteDeps): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (path !== "/api/primary-bot" && !path.startsWith("/api/primary-bot/")) return PASS;
    if (method !== "GET" && deps.fromBot(req)) return json(res, 403, { error: "Bots cannot change Primary Bot settings" });

    if (path === "/api/primary-bot" && method === "GET") return json(res, 200, deps.view());

    if (path === "/api/primary-bot" && method === "PUT") {
      const body = await readBody(req);
      const error = settingsPatchError(body);
      if (error) return json(res, error === PRIMARY_BOT_LOCKED ? 403 : 400, { error });
      deps.update(body as Record<string, unknown>);
      return json(res, 200, deps.view());
    }

    if (path === "/api/primary-bot/sweep" && method === "POST") {
      if (!deps.enabled()) return json(res, 409, { error: "Primary Bot is off. Turn it on to run a sweep." });
      const sweep = deps.sweep();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waited = await Promise.race([
        sweep.then((record) => ({ done: true as const, record })),
        new Promise<{ done: false }>((resolve) => { timer = setTimeout(() => resolve({ done: false }), deps.waitMs ?? 20_000); }),
      ]);
      clearTimeout(timer);
      return json(res, 200, { ...waited, view: deps.view() });
    }

    if (path === "/api/primary-bot/move" && method === "POST") {
      const body = await readBody(req);
      const botId = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).botId : undefined;
      if (typeof botId !== "string" || !botId) return json(res, 400, { error: "send { botId }" });
      const outcome = deps.moveIntoChibi(botId);
      if (!outcome.ok) return json(res, outcome.status, { error: outcome.error });
      return json(res, 200, outcome.result);
    }

    if (path === "/api/primary-bot/intro" && method === "POST") {
      deps.markIntroSeen();
      return json(res, 200, deps.view());
    }

    return PASS;
  };
}
