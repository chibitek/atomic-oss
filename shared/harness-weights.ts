// Harness weights (docs/chibitek/engine-tiers.md, "Harness-aware order").
// A model's class comes from its leaderboard score alone; how well it works
// also depends on the harness that drives it (Erick, 2026-11-13: Grok Bot
// ran models graded below the frontier and did better work overall). Inside
// a class, ladders therefore order rungs by harness weight first, then by
// the model's rank. Classes are untouched.
//
// The weekly Chibitek rankings document may carry a `harnesses` block that
// replaces any of these without an app build (server/model-levels).

/** 0 to 1, by driver kind. A model maker's own agent harness is 1; an agent
 * harness that drives many makers' models is a little lower; a plain API
 * wrapper with no agent loop of its own is lowest. */
export const DEFAULT_HARNESS_WEIGHTS: Readonly<Record<string, number>> = {
  claudeAgent: 1, codex: 1, grokAgent: 1, antigravityAgent: 1, museCode: 1, kimiAgent: 1, vibeAgent: 1, qwenAgent: 1,
  // Atomic Engine is Hermes under the hood, run on the person's Atomic
  // accounts: the same weight (Erick, 2026-11-15).
  hermesAgent: 0.9, atomicEngine: 0.9,
  cursorAgent: 0.8, opencodeGo: 0.8, droidAgent: 0.8,
  ollamaCloud: 0.5, "openai-compat": 0.5, mistral: 0.5, minimax: 0.5,
};

/** A harness nobody has weighed yet: between a multi-model harness and a plain wrapper. */
export const UNKNOWN_HARNESS_WEIGHT = 0.6;

export type HarnessWeights = Readonly<Record<string, number>>;

/** The `harnesses` block of a published document: driver kind to a number
 * from 0 to 1. Anything else in it is dropped; undefined when nothing is usable. */
export function parseHarnessWeights(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [driverKind, weight] of Object.entries(value)) {
    if (/^[A-Za-z0-9][\w.-]{0,199}$/.test(driverKind) && typeof weight === "number" && weight >= 0 && weight <= 1) out[driverKind] = weight;
  }
  return Object.keys(out).length ? out : undefined;
}

export const harnessWeight = (driverKind: string, published?: HarnessWeights): number =>
  published?.[driverKind] ?? DEFAULT_HARNESS_WEIGHTS[driverKind] ?? UNKNOWN_HARNESS_WEIGHT;
