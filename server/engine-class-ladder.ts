import type { ModelClass, LadderEntry } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "./contracts.ts";
import { resolveFailover, type LadderContext } from "./engine-tiers.ts";

/** Preview and start an explicitly chosen class using the same checks as failover. */
export function resolveClassLadder(ladder: readonly LadderEntry[], selection: ModelSelection, context: LadderContext,
  modelClass: ModelClass, classOf: (driverKind: string, model: string) => ModelClass | undefined) {
  return resolveFailover({ ladder, failed: selection, context, tried: new Set(), modelClass, mayDrop: false,
    classOf: (candidate, model) => classOf(candidate.driverKind, model) });
}
