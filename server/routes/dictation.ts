// Atomic Dictation's server routes (docs/chibitek/dictation.md):
//
//   POST /api/dictation/cleanup  { text, context?: string[], app?: { name? }, allowSubscriptions?: boolean }
//        → { text: string | null, source, reason? }
//   GET  /api/hipaa              { enabled, source, locked }
//   PUT  /api/hipaa              { enabled: boolean }  (Settings > Dictation)
//
// Both are admin scope by path (request-auth.ts requiredScope). Cleanup is
// for the desktop app only: the helper's words reach it through Electron
// main, which adds the desktop owner capability; a bot's token, a connected
// assistant, a paired phone or a shared server's service loopback is refused.
// The HIPAA switch is the Administrator's: the desktop owner or an admin
// session, never a bot, and never when MDM or the environment decides it.
import type { IncomingMessage } from "node:http";

import { cleanupDictation, MAX_CLEANUP_CHARS, type CleanupRoute } from "../dictation.ts";
import { runTextAction, TEXT_ACTIONS, type TextAction } from "../text-actions.ts";
import type { HipaaState } from "../hipaa.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface DictationRouteDeps {
  hipaa(): HipaaState;
  saveHipaa(enabled: boolean): void;
  /** Engines for one cleanup; `allowSubscriptions` is already false in HIPAA mode. */
  route(allowSubscriptions: boolean, action?: TextAction): CleanupRoute;
  fromBot(req: IncomingMessage): boolean;
  /** A hosted or shared workspace: there is no desktop to dictate on. */
  hosted(): boolean;
  timeoutMs?: number;
}

const desktopOwner = (auth: RequestAuth) => auth.kind === "loopback" && auth.trust !== "service";
const administrator = (auth: RequestAuth) => (desktopOwner(auth) || auth.kind === "session") && auth.scopes.includes("admin");

export function createDictationRoutes(deps: DictationRouteDeps): RouteHandler {
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path === "/api/hipaa") {
      if (method === "GET") return json(res, 200, deps.hipaa());
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot change HIPAA mode" });
      if (!administrator(auth)) return json(res, 403, { error: "Only an Administrator can change HIPAA mode" });
      const current = deps.hipaa();
      if (current.locked) {
        return json(res, 409, { error: current.source === "mdm" ? "Your organization manages HIPAA mode on this computer" : "HIPAA mode is set by this server's environment (ATOMIC_HIPAA_MODE)" });
      }
      const body = await readBody(req);
      if (!body || typeof body !== "object" || Array.isArray(body) || typeof (body as { enabled?: unknown }).enabled !== "boolean" || Object.keys(body).length !== 1) {
        return json(res, 400, { error: "send { enabled: true | false }" });
      }
      deps.saveHipaa((body as { enabled: boolean }).enabled);
      return json(res, 200, deps.hipaa());
    }

    if (path !== "/api/dictation/cleanup") return PASS;
    if (method !== "POST") return json(res, 405, { error: "method not allowed" });
    if (deps.fromBot(req) || !desktopOwner(auth)) return json(res, 403, { error: "Dictation auto-correct is for the desktop app on this computer" });
    if (deps.hosted()) return json(res, 409, { error: "Dictation does not run on a hosted or shared workspace" });
    const body = await readBody(req) as { text?: unknown; context?: unknown; app?: { name?: unknown }; allowSubscriptions?: unknown; action?: unknown } | null;
    if (!body || typeof body !== "object" || typeof body.text !== "string") return json(res, 400, { error: "send { text }" });
    if (body.text.length > MAX_CLEANUP_CHARS) return json(res, 200, { text: null, source: "none", reason: "too-long" });
    if (body.action !== undefined && !TEXT_ACTIONS.includes(body.action as TextAction)) return json(res, 400, { error: "Unknown text action" });
    const hipaa = deps.hipaa().enabled;
    const allowSubscriptions = body.allowSubscriptions === true && !hipaa;
    const appName = typeof body.app?.name === "string" ? body.app.name : undefined;
    const context = Array.isArray(body.context) ? body.context.filter((line): line is string => typeof line === "string").slice(-2).map((line) => line.slice(0, 1_000)) : [];
    const result = body.action !== undefined
      ? await runTextAction(body.text, body.action as TextAction, deps.route(allowSubscriptions, body.action as TextAction), deps.timeoutMs)
      : await cleanupDictation(body.text, deps.route(allowSubscriptions), { appName, timeoutMs: deps.timeoutMs, context });
    return json(res, 200, { ...result, hipaa });
  };
}
