// The Computer panel's Terminal tab (docs/computer-terminal.md):
//
//   POST   /api/bots/:id/terminal          { place: "vm" | "cloud" | "local", threadId?, cols?, rows? } → { id, label }
//   GET    /api/terminal/:id/stream        newline-delimited JSON TerminalEvent frames, open until exit
//   POST   /api/terminal/:id/input         { data: string }
//   DELETE /api/terminal/:id
//
// For the person at the desktop: an admin session, the desktop owner, or a
// paired phone the owner gave terminal access (companion/src/routes.ts).
// A bot's token, a connected assistant and a service loopback are refused.
// Which shell runs where is the server's decision (deps.spec), never the
// client's: the request names a place, not a command.
import type { RequestAuth } from "../request-auth.ts";
import { clampSize, type TerminalRegistry, type TerminalSpec } from "../terminal.ts";
import { PASS, type RouteHandler } from "./table.ts";

/** Under the 90-second idle timeout the phone's stream session uses. */
const KEEPALIVE_MS = 25_000;

export type TerminalPlace = "vm" | "cloud" | "local";

export interface TerminalRouteDeps {
  registry: TerminalRegistry;
  /** Resolve the shell for a bot at a place; throw `{status, message}` to refuse. */
  spec(botId: string, place: TerminalPlace, threadId: string | undefined, size: { cols: number; rows: number }): Promise<TerminalSpec>;
}

const owner = (auth: RequestAuth): string | null => {
  if (!auth.scopes.includes("admin")) return null;
  if (auth.kind === "session") return `session:${auth.session.id}`;
  // A paired phone reaches the server through the companion as a loopback
  // owner; its shells are its own, not the desktop's or another phone's.
  if (auth.kind === "loopback" && auth.trust !== "service") return auth.device ? `companion:${auth.device}` : "desktop";
  return null;
};

export function createTerminalRoutes(deps: TerminalRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    const open = path.match(/^\/api\/bots\/([\w-]+)\/terminal$/);
    const session = path.match(/^\/api\/terminal\/([\w-]+)(?:\/(stream|input))?$/);
    if (!open && !session) return PASS;
    const who = owner(auth);
    if (!who) return json(res, 403, { error: "The terminal is for the person at this computer" });

    if (open) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req) as { place?: unknown; threadId?: unknown; cols?: unknown; rows?: unknown } | null;
      const place = body?.place;
      if (place !== "vm" && place !== "cloud" && place !== "local") return json(res, 400, { error: "send { place: \"vm\" | \"cloud\" | \"local\" }" });
      const threadId = typeof body?.threadId === "string" && /^[\w-]{1,128}$/.test(body.threadId) ? body.threadId : undefined;
      const size = { cols: clampSize(body?.cols, 100), rows: clampSize(body?.rows, 30) };
      let spec: TerminalSpec;
      try {
        spec = await deps.spec(open[1], place, threadId, size);
        const opened = deps.registry.open(spec, who);
        return json(res, 200, { id: opened.id, label: opened.label });
      } catch (error) {
        const status = (error as { status?: number }).status;
        return json(res, typeof status === "number" ? status : 500, { error: error instanceof Error ? error.message : String(error) });
      }
    }

    const live = deps.registry.get(session![1]);
    if (!live || live.owner !== who) return json(res, 404, { error: "no such terminal" });
    const action = session![2];
    if (action === "stream") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      res.writeHead(200, { "content-type": "application/x-ndjson", "cache-control": "no-cache", "x-accel-buffering": "no" });
      req.socket.setTimeout(0);
      // A blank line every so often keeps a quiet shell's stream from looking
      // dead to a phone's idle timeout; readers skip empty lines.
      const keepalive = setInterval(() => res.write("\n"), KEEPALIVE_MS);
      keepalive.unref?.();
      const unsubscribe = live.subscribe((event) => {
        res.write(`${JSON.stringify(event)}\n`);
        if (event.type === "exit") res.end();
      });
      res.on("close", () => {
        clearInterval(keepalive);
        unsubscribe();
      });
      return;
    }
    if (action === "input") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req, 64 * 1024) as { data?: unknown } | null;
      if (typeof body?.data !== "string") return json(res, 400, { error: "send { data }" });
      live.write(body.data);
      return json(res, 200, { ok: true });
    }
    if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
    live.close();
    return json(res, 200, { ok: true });
  };
}
