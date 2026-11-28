// Settings → Engines and tiers → "Check answers with Jev after a model
// switch" (docs/chibitek/engine-tiers.md, "Answer checks with Jev").
//   GET /api/jev/answer-checks   { enabled, threshold, keySet, via, available, refusal }
//   PUT /api/jev/answer-checks   { enabled?: boolean, threshold?: number }
// Admin scope by path. Changes come only from the desktop app (the owner's
// loopback) or a paired client's session: never from a bot's capability
// token, a connected assistant, a shared server's service loopback, or a
// hosted workspace. The key itself is never read back: only whether one is set.
import type { IncomingMessage } from "node:http";
import { answerCheckSettings, MAX_ANSWER_CHECK_THRESHOLD, MIN_ANSWER_CHECK_THRESHOLD, type AnswerCheckSettings } from "../jev/answer-check.ts";
import type { JevRoute } from "../jev/key.ts";
import type { RequestAuth } from "../request-auth.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface JevRouteDeps {
  /** config.json's raw `jevAnswerChecks`. */
  settings(): unknown;
  save(value: AnswerCheckSettings): void;
  /** The route a check would use, when a key is set. */
  route(): JevRoute | undefined;
  /** A hosted or shared workspace: checks never run there. */
  hosted(): boolean;
  /** The workspace is in HIPAA mode: checks never run. */
  hipaa(): boolean;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
}

/** The desktop app (owner loopback) or a paired client's session. */
export const desktopOrPaired = (auth: RequestAuth): boolean =>
  (auth.kind === "loopback" && auth.trust !== "service") || auth.kind === "session";

export function createJevRoutes(deps: JevRouteDeps): RouteHandler {
  const view = () => {
    const settings = answerCheckSettings(deps.settings());
    const route = deps.route();
    const refusal = deps.hosted() ? "hosted" : deps.hipaa() ? "hipaa" : !route ? "no_key" : null;
    return { ...settings, keySet: Boolean(route), via: route?.via ?? null, available: !deps.hosted() && !deps.hipaa(), refusal,
      min: MIN_ANSWER_CHECK_THRESHOLD, max: MAX_ANSWER_CHECK_THRESHOLD };
  };
  return async ({ req, res, path, method, auth, json, readBody }) => {
    if (path !== "/api/jev/answer-checks") return PASS;
    if (method === "GET") return json(res, 200, view());
    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    if (deps.fromBot(req)) return json(res, 403, { error: "Bots cannot change answer checks" });
    if (!desktopOrPaired(auth)) return json(res, 403, { error: "Answer checks can be changed only from the desktop app or a paired client" });
    if (deps.hosted()) return json(res, 409, { error: "Answer checks do not run on a hosted or shared workspace" });
    const body = await readBody(req);
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "send { enabled?: boolean, threshold?: number }" });
    const keys = Object.keys(body);
    if (keys.length === 0 || keys.some((key) => key !== "enabled" && key !== "threshold")) {
      return json(res, 400, { error: "send { enabled?: boolean, threshold?: number }" });
    }
    const current = answerCheckSettings(deps.settings());
    const next: AnswerCheckSettings = { ...current };
    if ("enabled" in body) {
      if (typeof body.enabled !== "boolean") return json(res, 400, { error: "enabled must be true or false" });
      next.enabled = body.enabled;
    }
    if ("threshold" in body) {
      const threshold = body.threshold;
      if (typeof threshold !== "number" || !Number.isFinite(threshold) || threshold < MIN_ANSWER_CHECK_THRESHOLD || threshold > MAX_ANSWER_CHECK_THRESHOLD) {
        return json(res, 400, { error: `threshold must be a number from ${MIN_ANSWER_CHECK_THRESHOLD} to ${MAX_ANSWER_CHECK_THRESHOLD}` });
      }
      next.threshold = Math.round(threshold * 100) / 100;
    }
    deps.save(next);
    return json(res, 200, view());
  };
}
