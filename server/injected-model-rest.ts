// Rests and sign-in for a model an engine's CLI sends to another host.
//
// Claude Code lists this Mac's Ollama models (and Ollama Cloud tags served
// through it) as `ollama::<model>` ids (server/drivers/local-inject.ts): the
// turn runs with ANTHROPIC_BASE_URL pointed at that host, so it never uses
// the Claude account the engine is signed in to. A usage limit or a lost
// sign-in on that account says nothing about the model, and must not move a
// thread pinned to it: before this, such a thread on a Claude engine at its
// session limit was moved off its Ollama model onto another Claude account.
import { decodeInjectId } from "./drivers/local-inject.ts";
import { ATOMIC_ENGINE_INSTANCE, modelProvider, type EngineCandidate } from "./harness-import/engine-policy.ts";
import { isModelAccessRefused } from "./model-access-refusal.ts";
import { permanentCause } from "./permanent-failure.ts";

/** The rest scope of a model whose turns go to another host. */
export const INJECTED_SCOPE = "injected";

/** Whether this model goes to another host than the engine's own account. */
export const injectedModel = (model: string | undefined): boolean => Boolean(model && decodeInjectId(model));

/** The scope a rest names: an injected model's own (never the engine's
 * account), the provider on an engine that runs many (Hermes' DeepInfra
 * models rest alone), or undefined for a whole-engine rest. */
export function restScope(candidate: Pick<EngineCandidate, "instanceId" | "driverKind">, model: string | undefined): string | undefined {
  if (!model) return undefined;
  return injectedModel(model) ? INJECTED_SCOPE : modelProvider(candidate, model);
}

/** The scope of a rest for one model its account may not use, on an engine
 * with no providers to rest instead (Claude, Codex): `model:<id>`. */
export const modelScope = (model: string | undefined): string | undefined => (model ? `model:${model}` : undefined);

/** That scope when the failure is a model refusal (a plan that does not open
 * the model, an unknown id; model-access-refusal.ts), else undefined. Without
 * it the rest had no scope and one bot on a refused model benched every bot
 * on the engine's other models. */
export const refusedModelScope = (message: string | undefined, model: string | undefined): string | undefined =>
  (message && isModelAccessRefused(message) ? modelScope(model) : undefined);

/** Whether the engine's account state (signed out, resting) stops this model. */
export const accountStops = (model: string | undefined): boolean => !injectedModel(model);

/** A limit on one model family, in the provider's own words ("You've hit
 * your Fable limit ... Switch to another model"): the word before "limit" is
 * part of the model's id, so the account's other models still have room and
 * that model rests alone. "5-hour limit" and "usage limit" name no model. */
export const limitedModelScope = (message: string | undefined, model: string | undefined): string | undefined => {
  const word = /\bhit your ([a-z][\w.]{2,}) limit\b/i.exec(message ?? "")?.[1]?.toLowerCase();
  return word && model?.toLowerCase().includes(word) ? modelScope(model) : undefined;
};

/** The scope a failed turn's rest names. A stall, a dead key and a failure
 * before the prompt was accepted (`setup`: session, gateway) are the whole
 * engine's; otherwise the provider, the refused model or the limited model.
 * A permanent provider failure is the provider's on an engine that runs
 * many, and a retired model rests alone: the account's other models, and an
 * engine's other providers, still work. */
export function failureRestScope(candidate: Pick<EngineCandidate, "instanceId" | "driverKind">, model: string | undefined,
  failure: { kind: string; message: string; permanent?: boolean; setup?: boolean }): string | undefined {
  if (failure.kind === "stalled" || failure.setup) return undefined;
  if (failure.permanent) {
    if (failure.kind !== "provider_error") return undefined;
    return restScope(candidate, model) ?? (permanentCause(failure.kind, failure.message) === "retired-model" ? modelScope(model) : undefined);
  }
  return restScope(candidate, model) ?? refusedModelScope(failure.message, model)
    ?? (failure.kind === "usage_limited" ? limitedModelScope(failure.message, model) : undefined);
}

/** Where a failed turn's rest lands, and whether it lasts until the person
 * fixes what broke (server/permanent-failure.ts). Atomic Engine never rests
 * that long: it runs the other engines' accounts and owns none, so a dead
 * key, plan or model it reports is one of theirs, and benching the engine
 * every bot starts on would stop them all over one account. It rests as for
 * any other failure, and the account's own engine takes the long rest when a
 * turn fails on it. */
export function failureRest(candidate: Pick<EngineCandidate, "instanceId" | "driverKind"> | undefined, model: string | undefined,
  failure: { kind: string; message: string; permanent?: boolean; setup?: boolean }): { scope: string | undefined; permanent: boolean } {
  const permanent = Boolean(failure.permanent) && candidate?.instanceId !== ATOMIC_ENGINE_INSTANCE;
  return { scope: candidate ? failureRestScope(candidate, model, { ...failure, permanent }) : undefined, permanent };
}
