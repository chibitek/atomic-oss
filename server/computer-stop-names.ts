// The names a stop line gives, on a turn that must drive a computer, for the
// engines a ladder passed over (restingLine's `computer` argument). Both stop
// paths use it: restingStop at a turn's start and finalizeConnectionCapPick
// mid-turn.
import { canDriveComputer, engineHealth, type TurnComputer } from "./engine-tiers.ts";
import type { EngineCandidate } from "./harness-import/engine-policy.ts";

/** Of these engines, which cannot drive `computer`, and which could but were
 * skipped as signed out or unavailable before any rest was read (once
 * dropped from the line, 2026-11-10, so "Codex needs sign-in" never showed).
 * Each engine once, by display name.
 *
 * The ladder's own skip reason decides, so an engine it passed over for
 * something else (refused, no model, resting) is never named as one sign-in
 * away. An entry with no reason (the bot's own engine, which the ladder does
 * not list) is read from its health. */
export function computerStopNames(candidates: readonly EngineCandidate[], skipped: ReadonlyArray<{ instanceId: string; reason?: string }>, computer: TurnComputer):
  { engines: string[]; signedOut: string[]; unavailable: string[] } {
  const names = { engines: [] as string[], signedOut: [] as string[], unavailable: [] as string[] };
  const reasons = new Map<string, string | undefined>();
  for (const skip of skipped) reasons.set(skip.instanceId, reasons.get(skip.instanceId) ?? skip.reason);
  for (const [instanceId, reason] of reasons) {
    const candidate = candidates.find((entry) => entry.instanceId === instanceId);
    if (!candidate) continue;
    if (!canDriveComputer(candidate, computer)) { names.engines.push(candidate.displayName); continue; }
    const why = reason ?? engineHealth(candidate);
    if (why === "signed-out") names.signedOut.push(candidate.displayName);
    else if (why === "unavailable") names.unavailable.push(candidate.displayName);
  }
  return names;
}
