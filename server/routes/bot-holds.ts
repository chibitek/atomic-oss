// Pausing a bot or a team (server/bot-holds.ts).
//   GET  /api/paused                          { bots, teams, heldBots }
//   POST /api/paused { kind, id, paused }     pauses or resumes one; pausing also stops its running work
// Admin scope. A bot cannot pause or resume anyone, itself included.
import type { IncomingMessage } from "node:http";
import { z } from "zod";

import type { BotHolds, HoldKind } from "../bot-holds.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BotHoldRouteDeps {
  holds: BotHolds;
  fromBot(req: IncomingMessage): boolean;
  /** The bot's or team's name when it exists here; null when it does not. */
  named(kind: HoldKind, id: string): string | null;
  /** Stops every running turn, routine run and handoff of these bots; how many conversations it stopped. */
  stop(botIds: readonly string[]): Promise<number>;
  audit(entry: { kind: HoldKind; id: string; name: string; paused: boolean }, auth: RequestAuth, req: IncomingMessage): void;
}

const body = z.object({ kind: z.enum(["bot", "team"]), id: z.string().trim().min(1).max(200), paused: z.boolean() }).strict();

export function createBotHoldRoutes(deps: BotHoldRouteDeps): RouteHandler {
  const view = () => ({ ...deps.holds.state(), heldBots: deps.holds.heldBots() });
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/paused") return PASS;
    if (method === "GET") return json(res, 200, view());
    if (method !== "POST") return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Only a person can pause or resume a bot." });
    const parsed = body.safeParse(await readBody(req));
    if (!parsed.success) return json(res, 400, { error: "Send kind (bot or team), id and paused (true or false)." });
    const { kind, id, paused } = parsed.data;
    const name = deps.named(kind, id);
    if (name === null) return json(res, 404, { error: kind === "bot" ? "No such bot" : "No such team" });
    const newlyHeld = deps.holds.set(kind, id, paused);
    const stopped = newlyHeld.length ? await deps.stop(newlyHeld) : 0;
    deps.audit({ kind, id, name, paused }, auth, req);
    json(res, 200, { ...view(), stopped });
  };
}
