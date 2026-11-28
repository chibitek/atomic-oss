// Which pick a turn takes when the ladder's own walk (resolveLadder) and the
// class-aware walk across every engine (resolveFailover) disagree.
//
// resolveLadder sees only the subscriptions a ladder names (and Ollama
// Cloud), and it orders free models by the order their accounts were added.
// So when every named subscription was out it handed the turn to a free
// model, or a key, even though another subscription the person has was
// ready, and the free model it chose ignored the class the turn needs.
// The rule (docs/chibitek/engine-tiers.md): every subscription, in any
// class, then free models (when allowed) in class order, then pay-per-use.
import type { LadderChoice } from "./engine-tiers.ts";

type Band = LadderChoice["band"];

/** Whether the class-aware walk is worth running: the ladder found no
 * subscription (a free model, a key, or nothing while the thread's own
 * engine is out). */
export function needsWiderWalk(first: { band: Band } | undefined, ownOut: boolean): boolean {
  return first ? first.band !== "subscription" : ownOut;
}

/** Whether the class-aware pick replaces the ladder's: always when the ladder
 * found nothing; a subscription always beats a free model or a key; a free
 * model picked in class order beats one picked by the order it was added. */
export function takeWider(first: { band: Band } | undefined, wider: { band: Band } | undefined): boolean {
  if (!first) return true;
  if (first.band === "subscription" || !wider) return false;
  if (wider.band === "subscription") return true;
  return first.band === "free" && wider.band === "free";
}
