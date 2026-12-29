// When an ACP engine refuses the model a thread is pinned to: which models to
// try instead, in what order, and the loop that tries them. Shared by the
// session/set_config_option pin (acp/core.ts selectModel; Antigravity says
// "Model '<id>' is not available for the current authentication method" there)
// and the configureSession pin (droid, grok). The core owns the protocol; this
// file owns the policy.
import type { ModelCatalog } from "../../contracts.ts";
import { isModelRejection } from "../retry.ts";

const EFFORT_LADDER = ["xhigh", "high", "medium", "low"] as const;

/** The ids one effort level or more below the requested one, nearest first:
 * "gemini-3.8-flash-high" -> ["gemini-3.8-flash-medium", "gemini-3.8-flash-low"].
 * Empty when the id carries no effort suffix or is already the lowest. */
export function lowerEffortSiblings(requested: string): string[] {
  const match = /^(.*)-(xhigh|high|medium|low)$/.exec(requested);
  if (!match) return [];
  return EFFORT_LADDER.slice(EFFORT_LADDER.indexOf(match[2] as (typeof EFFORT_LADDER)[number]) + 1).map((effort) => match[1] + "-" + effort);
}

/** Where a refused model goes: the same model one effort down first (only ids
 * the engine itself named, so none is invented), then the model the session is
 * already on (the engine's own default), the catalog default, whatever the
 * session advertised, and the rest of the catalog. Never the id that was
 * refused, and at most three tries beyond the effort siblings so a dead
 * catalog cannot loop. */
export function modelFallbackCandidates(
  requested: string,
  catalog: ModelCatalog,
  sessionModels: Array<{ modelId?: string }>,
  current?: string | null,
): string[] {
  const known = [catalog.default, current, ...sessionModels.map((m) => m.modelId), ...catalog.options.map((o) => o.id)];
  const siblings = lowerEffortSiblings(requested).filter((id) => known.includes(id));
  const out: string[] = [];
  for (const id of [...siblings, current, ...known]) {
    if (typeof id !== "string" || !id || id === requested || out.includes(id)) continue;
    out.push(id);
    if (out.length === siblings.length + 3) break;
  }
  return out;
}

/** The model ids a session's config options offer (the select option named by
 * configId), flattened across option groups. */
export function offeredModelIds(configResult: unknown, configId: string): string[] {
  const options = (configResult as { configOptions?: unknown } | null)?.configOptions;
  const option = (Array.isArray(options) ? options : []).find((entry) => (entry as { id?: unknown } | null)?.id === configId);
  const out: string[] = [];
  const visit = (entry: unknown): void => {
    const { options: nested, value } = (entry ?? {}) as { options?: unknown; value?: unknown };
    if (Array.isArray(nested)) return nested.forEach(visit);
    if (typeof value === "string" && value && !out.includes(value)) out.push(value);
  };
  const choices = (option as { options?: unknown } | undefined)?.options;
  if (Array.isArray(choices)) choices.forEach(visit);
  return out;
}

/** Pin `requested`; when the engine refuses that id, run on the nearest model it
 * does offer. Null when the pin took (nothing to report); otherwise the model
 * that landed and the engine's words, for session.model-fallback. A failure
 * that is not the engine refusing the id (transport, auth, the did-not-switch
 * guard inside `pin`) is rethrown untouched. When no candidate lands, throws
 * the first refusal, reworded by `describe` when the driver has words for it. */
export async function pinWithFallback(input: {
  requested: string;
  pin: (model: string) => Promise<void>;
  /** The model the session is on before any pin: the engine's own default. */
  engineDefault: () => string | null;
  candidates: (engineDefault: string | null) => string[];
  describe?: (requested: string, engineMessage: string) => string;
}): Promise<{ model: string; reason: string } | null> {
  const { requested, pin } = input;
  const refusal = await pin(requested).then(() => null, (error: unknown) => {
    if (!isModelRejection(error, requested)) throw error;
    return error;
  });
  if (!refusal) return null;
  const engineDefault = input.engineDefault();
  for (const candidate of input.candidates(engineDefault)) {
    try {
      // the session already runs its own default: nothing to set
      if (candidate !== engineDefault) await pin(candidate);
      return { model: candidate, reason: message(refusal).slice(0, 200) };
    } catch (next) {
      if (!isModelRejection(next, candidate)) throw next;
    }
  }
  const described = input.describe?.(requested, message(refusal));
  throw described ? Object.assign(new Error(described), refusal as object) : refusal;
}

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

