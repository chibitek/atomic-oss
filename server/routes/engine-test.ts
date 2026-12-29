// Settings → AI & accounts: "Test" on an account row.
//   POST /api/engines/:instanceId/test   one tiny real turn on that engine
// The same turn a silent probe sends (server/engine-turn-test.ts), with the
// engine's own sign-in or key, so a pass means the next real turn will work.
//
// A pass ends every rest on the engine, whatever its reason: the person
// fixed the account (added a plan, replaced a key, signed in) and has just
// seen it work. A failure, a timeout or a refusal never touches a rest.
// Ordinary settings (admin scope by path), but never from a bot.
import type { IncomingMessage } from "node:http";

import type { EngineTestResponse } from "../../shared/engine-test.ts";
import type { ProviderSnapshot } from "../contracts.ts";
import type { TurnTestResult } from "../engine-turn-test.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface EngineTestRouteDeps {
  /** The engine as it is now, freshly described; undefined when there is none. */
  describe(instanceId: string): Promise<{ instanceId: string; snapshot: ProviderSnapshot } | undefined>;
  run(instanceId: string): Promise<TurnTestResult>;
  /** End every rest on the engine, recorded as a person's test; false when it had none. */
  clearRest(instanceId: string): boolean;
  /** Hosted workspaces run on the administrator's models: nothing to test. */
  disabled(): boolean;
  /** The request carries a bot's internal capability token. */
  fromBot(req: IncomingMessage): boolean;
  log?(line: string): void;
}

const TEST_PATH = /^\/api\/engines\/([^/]+)\/test$/;

export function createEngineTestRoutes(deps: EngineTestRouteDeps): RouteHandler {
  const log = deps.log ?? ((line: string) => console.error(line));
  return async ({ req, res, path, method, json }) => {
    const match = method === "POST" ? TEST_PATH.exec(path) : null;
    if (!match) return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Only a person can test an account." });
    if (deps.disabled()) return json(res, 403, { error: "Accounts are managed by this server's administrator." });
    let instanceId: string;
    try {
      instanceId = decodeURIComponent(match[1]!);
    } catch {
      return json(res, 404, { error: "no such engine" });
    }
    const engine = await deps.describe(instanceId);
    if (!engine) return json(res, 404, { error: "no such engine" });
    const { snapshot } = engine;
    const account = snapshot.account ? { account: snapshot.account } : {};
    const answer = (body: EngineTestResponse) => json(res, 200, body);
    if (snapshot.state !== "available") {
      return answer({ ok: false, cause: "unavailable", ...(snapshot.reason ? { message: snapshot.reason } : {}) });
    }
    if (snapshot.authenticated === false) return answer({ ok: false, cause: "signed-out" });

    const result = await deps.run(instanceId);
    if (result.ok) {
      const restCleared = deps.clearRest(instanceId);
      log(`[accounts] ${instanceId} test passed${restCleared ? ", rest cleared" : ""}`);
      return answer({ ok: true, restCleared, ...account });
    }
    if (result.cause === "busy") return json(res, 409, { error: "A test of this account is already running." });
    if (result.cause === "unavailable") return json(res, 404, { error: "no such engine" });
    if (result.cause !== "provider") {
      log(`[accounts] ${instanceId} test failed: ${result.cause}`);
      return answer({ ok: false, cause: result.cause, ...account });
    }
    log(`[accounts] ${instanceId} test failed: ${result.failure ?? "provider_error"}`);
    return answer({ ok: false, cause: "provider", ...(result.failure ? { failure: result.failure } : {}),
      ...(result.message ? { message: result.message } : {}), ...account });
  };
}
