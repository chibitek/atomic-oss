// Stop one bot's turn in one of its own conversations.
//   POST /api/bots/:botId/threads/:threadId/stop
//
// The narrow form of POST /api/bots/:id/interrupt: it names the thread in the
// path and never falls through to a room turn, a routine in another thread,
// or the bot's selected thread. It is the one stop a connected assistant may
// make (request-auth.ts ASSISTANT_ALLOW), because it reaches exactly the
// conversations that assistant can already write to with
// POST /api/bots/:id/messages.
import { PASS, type RouteHandler } from "./table.ts";

export interface ThreadStopDeps {
  /** The bot exists and the thread is one of its own conversations. */
  owns(botId: string, threadId: string): boolean;
  /** A turn is running or starting there, a routine is running there, or
   * the conversation is waiting on teammates. */
  working(botId: string, threadId: string): boolean;
  /** Stops that thread's turn, exactly as Stop in the app does. */
  stop(botId: string, threadId: string): Promise<void>;
  /** Hold pending permission asks (and the next one) so they do not auto-deny. */
  hold(botId: string, threadId: string): Promise<"held" | "unavailable">;
  /** Clear a hold so the next permission uses the usual timeout policy. */
  resume(botId: string, threadId: string): Promise<"resumed" | "unavailable">;
}

const STOP = /^\/api\/bots\/([\w-]+)\/threads\/([\w-]+)\/stop$/;
const PAUSE = /^\/api\/bots\/([\w-]+)\/threads\/([\w-]+)\/pause$/;
const RESUME = /^\/api\/bots\/([\w-]+)\/threads\/([\w-]+)\/resume$/;

export function createThreadStopRoutes(deps: ThreadStopDeps): RouteHandler {
  return async ({ res, path, method, json }) => {
    const stop = STOP.exec(path);
    const pause = PAUSE.exec(path);
    const resume = RESUME.exec(path);
    const m = stop ?? pause ?? resume;
    if (!m) return PASS;
    if (method !== "POST") return json(res, 405, { error: "use POST" });
    const [, botId, threadId] = m as unknown as [string, string, string];
    if (!deps.owns(botId, threadId)) return json(res, 404, { error: "no such conversation for this bot" });
    if (pause) {
      const outcome = await deps.hold(botId, threadId);
      return json(res, 200, { ok: true, outcome });
    }
    if (resume) {
      const outcome = await deps.resume(botId, threadId);
      return json(res, 200, { ok: true, outcome });
    }
    // Nothing running: a no-op, so a late Stop never marks a finished
    // request as cancelled.
    if (!deps.working(botId, threadId)) return json(res, 200, { ok: true, wasWorking: false });
    await deps.stop(botId, threadId);
    return json(res, 200, { ok: true, wasWorking: true });
  };
}
