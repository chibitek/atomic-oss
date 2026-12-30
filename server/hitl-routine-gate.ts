// Server side of the HITL routine template gate (shared/hitl-routine-templates.ts).
//
// A routine run snapshots its prompt. When that snapshot starts with the
// HITL gate marker, an outbound send, publish or deploy requested while the
// run is active is never answered for the person: Full access, GOD MODE, a
// delegated grant or an Auto-review rule may not approve it. The approval
// card stays open until the person decides.
import { hitlOutboundKind, isHitlGatedPrompt, type HitlOutboundKind } from "../shared/hitl-routine-templates.ts";

export interface HitlGateRun {
  prompt?: string;
  status: string;
}

export const HITL_HELD_NOTE = "This routine waits for your approval before anything is sent, published or deployed.";

/** The outbound kind held for the person, or null when the gate does not apply. */
export function hitlHeldOutbound(input: {
  permission: boolean;
  run: HitlGateRun | null | undefined;
  tool: string;
  summary?: string;
}): HitlOutboundKind | null {
  if (!input.permission || !input.run) return null;
  if (!["running", "waiting"].includes(input.run.status)) return null;
  if (!isHitlGatedPrompt(input.run.prompt)) return null;
  return hitlOutboundKind(input.tool, input.summary);
}

/** Clears an automatic approval when the HITL gate holds the action. */
export function applyHitlRoutineGate<V extends { approve: string | null }>(
  verdict: V | null,
  input: Parameters<typeof hitlHeldOutbound>[0],
): V | { approve: null; source: "no-grant" } | null {
  if (!verdict?.approve) return verdict;
  return hitlHeldOutbound(input) ? { approve: null, source: "no-grant" } : verdict;
}
