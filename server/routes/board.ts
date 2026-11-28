// Board of Advisors (server/board):
//   GET /api/board   the board's seats and decisions, read from the Nexus folder
// Read-only. Refused to a bot's capability token: the page is for the person.
import type { IncomingMessage } from "node:http";

import type { BoardSnapshot } from "../../shared/board.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface BoardRouteDeps {
  read: () => Promise<BoardSnapshot>;
  fromBot?: (req: IncomingMessage) => boolean;
}

export function createBoardRoutes(deps: BoardRouteDeps): RouteHandler {
  return async ({ req, res, path, method, json }) => {
    if (path !== "/api/board") return PASS;
    if (deps.fromBot?.(req)) return json(res, 403, { error: "The Board page is for the person, not bots." });
    if (method !== "GET") return json(res, 405, { error: "Use GET." });
    try {
      return json(res, 200, await deps.read());
    } catch (error) {
      return json(res, 503, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}
