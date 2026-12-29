// Timers and alarms on this computer (server/timers.ts, docs/chibitek/timers.md):
//   GET    /api/timers        → { timers }
//   DELETE /api/timers/:id    cancel one, or stop it ringing → { timers }
// Admin scope by path (request-auth.ts default); a bot's token is refused.
import type { IncomingMessage } from "node:http";

import type { TimerBook } from "../timers.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createTimerRoutes(deps: { book: TimerBook; fromBot(req: IncomingMessage): boolean }): RouteHandler {
  return async ({ req, res, path, method, json }) => {
    if (path !== "/api/timers" && !path.startsWith("/api/timers/")) return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Timers are for the person using Atomic, not a bot" });
    if (path === "/api/timers") {
      return method === "GET" ? json(res, 200, { timers: deps.book.list() }) : json(res, 405, { error: "method not allowed" });
    }
    if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    // Already gone is what was asked for.
    deps.book.remove([path.slice("/api/timers/".length)]);
    return json(res, 200, { timers: deps.book.list() });
  };
}
