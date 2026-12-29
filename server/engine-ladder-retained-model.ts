import type { LadderEntry } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "./contracts.ts";
import type { LadderChoice, LadderContext } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";
import { perTokenModel } from "./harness-import/engine-policy.ts";

/** A stored model must satisfy the same availability and class checks as the proposed model. */
export function canRetainLadderModel(entry: LadderEntry, candidate: EngineCandidate, stored: ModelSelection,
  context: LadderContext, band: LadderChoice["band"], named: boolean): boolean {
  return candidate.instanceId === stored.instanceId &&
    (!entry.model || stored.model.toLowerCase().includes(entry.model.toLowerCase())) &&
    (stored.model === candidate.models.default || candidate.models.options.some(option => option.id === stored.model)) &&
    (band !== "subscription" || !perTokenModel(candidate, stored.model)) &&
    !context.resting?.(candidate, stored.model) && !context.accept?.(candidate, stored.model, entry, named);
}
