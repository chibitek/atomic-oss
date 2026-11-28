// Model classes (server/model-levels/, docs/chibitek/engine-tiers.md):
//   GET  /api/model-levels                    every model's class with its source, score, cost and speed,
//                                             the sources with their dates, and both attributions
//   POST /api/model-levels/refresh            "Refresh now": fetch every source again, regrade, regenerate ladders
//   PUT  /api/model-levels/overrides/:model   { modelClass: "Mezcal" | ... | null }  (null removes the override)
//   PUT  /api/model-levels/bands              { bands: { Mezcal, Plata, Reposado } | null }  (null restores the defaults)
// Admin-scoped like every route request-auth.ts does not open to clients,
// and changes are refused to a bot's internal capability token: Settings on
// the desktop or a paired client only. The Artificial Analysis API key is
// never part of any response.
import type { IncomingMessage } from "node:http";

import { isModelClass, MODEL_CLASSES, type ModelClass } from "../../shared/engine-tiers.ts";
import type { ModelLevels } from "../model-levels/index.ts";
import { checkedBands, isOverrideModelId } from "../model-levels/overrides.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface ModelLevelsRouteDeps {
  levels: Pick<ModelLevels, "report"> & Partial<Pick<ModelLevels, "refresh" | "setClassOverride" | "setBands">>;
  /** The request carries a bot's internal capability token. */
  fromBot?: (req: IncomingMessage) => boolean;
}

const PATH = "/api/model-levels";

export function createModelLevelsRoutes(deps: ModelLevelsRouteDeps): RouteHandler {
  return async ({ req, res, path, method, json, readBody }) => {
    if (path !== PATH && !path.startsWith(`${PATH}/`)) return PASS;
    res.setHeader("cache-control", "no-store");
    if (path === PATH) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      return json(res, 200, deps.levels.report());
    }
    const refresh = path === `${PATH}/refresh`;
    const override = /^\/api\/model-levels\/overrides\/(.+)$/.exec(path);
    const bands = path === `${PATH}/bands`;
    if (!refresh && !override && !bands) return PASS;
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change model classes" });

    if (refresh) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (!deps.levels.refresh) return json(res, 404, { error: "not found" });
      const lastRefresh = await deps.levels.refresh();
      return json(res, 200, { ...deps.levels.report(), lastRefresh });
    }

    if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
    const body = await readBody(req);
    const field = override ? "modelClass" : "bands";
    if (!body || typeof body !== "object" || Array.isArray(body) || !Object.hasOwn(body, field) || Object.keys(body).length !== 1) {
      return json(res, 400, { error: override
        ? `send { modelClass: ${MODEL_CLASSES.map((name) => `"${name}"`).join(" | ")} }, or { modelClass: null } to remove the override`
        : "send { bands: { Mezcal, Plata, Reposado } }, or { bands: null } to restore the defaults" });
    }
    const value = (body as Record<string, unknown>)[field];

    if (override) {
      let id: string;
      try {
        id = decodeURIComponent(override[1]!);
      } catch {
        return json(res, 400, { error: "bad model id" });
      }
      if (!isOverrideModelId(id)) return json(res, 400, { error: "bad model id" });
      if (value !== null && !isModelClass(value)) return json(res, 400, { error: `modelClass must be one of ${MODEL_CLASSES.join(", ")}, or null` });
      deps.levels.setClassOverride?.(id, value as ModelClass | null);
      return json(res, 200, deps.levels.report());
    }

    const checked = value === null ? null : checkedBands(value);
    if (checked === undefined) {
      return json(res, 400, { error: "bands must hold Mezcal, Plata and Reposado scores from 0 to 100, each higher than the next" });
    }
    deps.levels.setBands?.(checked);
    return json(res, 200, deps.levels.report());
  };
}
