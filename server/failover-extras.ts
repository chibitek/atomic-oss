// The engines a failover may use beyond the ones its ladders name
// (engine-tiers.ts resolveFailover), and how it reports the ones it passed
// over.
import type { LadderEntry, ModelClass } from "../shared/engine-tiers.ts";
import type { LadderResolution, LadderSkipReason } from "./engine-tiers.ts";
import { accountModel, freeCandidate, modelBilling, modelProvider, paidCandidate, perTokenModel, type EngineCandidate } from "./harness-import/engine-policy.ts";

/** Every subscription and local model the person has, and one model a class
 * from each key set up inside an engine that runs many providers, as a rung
 * of its model's class: a turn falls to any of them, not only to those a
 * ladder names. A free account offers one graded model a class: its default is
 * often just the first of a list that mixes in embedding and safety models.
 * Which stage takes a rung is resolveFailover's, so a key still comes last. */
export function failoverExtras(candidates: readonly EngineCandidate[], classOf: (candidate: EngineCandidate, model: string) => ModelClass | undefined,
  isLocal?: (candidate: EngineCandidate, model: string) => boolean): Map<ModelClass, LadderEntry[]> {
  const extras = new Map<ModelClass, LadderEntry[]>();
  for (const candidate of candidates) {
    if (paidCandidate(candidate) || candidate.driverKind === "boxAgent") continue;
    if (freeCandidate(candidate)) {
      const offered = new Set<ModelClass>();
      for (const model of new Set([candidate.models.default, ...candidate.models.options.map((option) => option.id)])) {
        const modelClass = model ? classOf(candidate, model) : undefined;
        if (!modelClass || offered.has(modelClass)) continue;
        offered.add(modelClass);
        extras.set(modelClass, [...(extras.get(modelClass) ?? []), { engine: candidate.instanceId, model, modelClass }]);
      }
      continue;
    }
    // An engine that runs many providers (Hermes, Atomic Engine) offers each
    // flat plan's models; an unlabelled one is neither a plan nor a key.
    const ids = candidate.models.options.map((option) => option.id);
    const multi = ids.some((id) => modelProvider(candidate, id) !== undefined);
    const hosted = (id: string) => modelBilling(candidate, id) === "local" || isLocal?.(candidate, id) === true;
    const own = accountModel(candidate);
    const sub = multi ? ids.filter((id) => modelProvider(candidate, id) !== undefined && modelBilling(candidate, id) === "subscription")
      : own && modelBilling(candidate, own) === undefined ? [own] : [];
    const keyed = new Set<string>();
    for (const model of new Set([...sub, ...ids.filter(hosted), ...ids.filter((id) => perTokenModel(candidate, id))])) {
      const modelClass = classOf(candidate, model) ?? "Añejo";
      if (perTokenModel(candidate, model)) {
        const slot = `${modelProvider(candidate, model)} ${modelClass}`;
        if (keyed.has(slot)) continue;
        keyed.add(slot);
      }
      extras.set(modelClass, [...(extras.get(modelClass) ?? []), { engine: candidate.instanceId, ...(multi || hosted(model) ? { model } : {}), modelClass }]);
    }
  }
  return extras;
}

/** One skip per engine, the most telling reason kept: a resting, paused or
 * refused engine says more than "not this class" or "a key, later". An
 * engine with a key waiting for the person's yes also keeps that skip, so a
 * resting plan on it never hides the question. */
export function mergeSkipped(skipped: LadderResolution["skipped"]): LadderResolution["skipped"] {
  const weak = new Set<LadderSkipReason>(["class", "key-later"]);
  const out = new Map<string, LadderResolution["skipped"][number]>();
  const paused = new Map<string, LadderResolution["skipped"][number]>();
  for (const skip of skipped) {
    if (skip.reason === "paused" && !paused.has(skip.instanceId)) paused.set(skip.instanceId, skip);
    const held = out.get(skip.instanceId);
    if (!held || (weak.has(held.reason) && !weak.has(skip.reason))) out.set(skip.instanceId, skip);
  }
  return [...out.values(), ...[...paused.values()].filter((skip) => out.get(skip.instanceId)?.reason !== "paused")];
}
