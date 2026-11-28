// ACP engines: read back the approval mode the agent actually applied
// (shared/approval-readback.ts has the comparison and the wording).
//
// The agent reports its mode in session/new or session/load
// (`modes.currentModeId`) and in `current_mode_update` notifications. A turn
// whose agent reports a LOOSER mode than requested is stopped before the
// prompt is sent, or interrupted if the report arrives mid-turn. An agent
// that does not report is logged as unverified: Atomic's permission broker
// still sees every request it does send.
import { compareEffectiveMode, looserModeMessage, type Readback } from "../../../shared/approval-readback.ts";
import type { SendTurnInput } from "../../contracts.ts";

import type { AcpConfig } from "./core.ts";

/** Per-driver readback rules, declared on AcpSupport. */
export interface AcpModeReadback {
  /** the engine's strictness table in shared/approval-readback.ts */
  ladder: string;
  /** the mode id this turn asked for, or null when there is none on the wire */
  expected: (config: AcpConfig, turn: SendTurnInput) => string | null;
  /** configureSession sends session/set_mode, so a mode reported before it is
   *  stale and only a later current_mode_update counts */
  setsModeOverWire?: boolean;
}

declare module "./core.ts" {
  interface AcpSupport {
    approvalModeReadback?: AcpModeReadback;
  }
}

interface ModeState {
  reported: string | null;
  onReported?: () => void;
}

const states = new WeakMap<object, ModeState>();
const stateOf = (session: object): ModeState => {
  let state = states.get(session);
  if (!state) states.set(session, (state = { reported: null }));
  return state;
};

/** The mode the agent last reported on this native session, if any. */
export function reportedMode(session: object): string | null {
  return states.get(session)?.reported ?? null;
}

/** session/new or session/load answered: keep `modes.currentModeId`. */
export function noteModeReport(session: object, result: unknown): void {
  const id = (result as { modes?: { currentModeId?: unknown } } | null)?.modes?.currentModeId;
  if (typeof id === "string" && id) stateOf(session).reported = id;
}

/** A session/update params object. True when it was a current_mode_update
 *  (recorded, and re-checked against a running turn). */
export function noteModeUpdate(session: { sessionId: string | null }, raw: unknown): boolean {
  const params = raw as { sessionId?: unknown; update?: { sessionUpdate?: unknown; currentModeId?: unknown } } | null | undefined;
  if (params?.update?.sessionUpdate !== "current_mode_update") return false;
  if (session.sessionId && params.sessionId === session.sessionId && typeof params.update.currentModeId === "string") {
    const state = stateOf(session);
    state.reported = params.update.currentModeId;
    state.onReported?.();
  }
  return true;
}

/** Before configureSession sends session/set_mode, an earlier report is stale. */
export function forgetStaleModeReport(session: object, support: { approvalModeReadback?: AcpModeReadback }): void {
  if (support.approvalModeReadback?.setsModeOverWire) stateOf(session).reported = null;
}

/** Compare what this turn asked for with what the agent reported. */
export function approvalReadbackFor(support: { approvalModeReadback?: AcpModeReadback }, config: AcpConfig, turn: SendTurnInput, reported: string | null): Readback {
  const rules = support.approvalModeReadback;
  if (!rules) return { status: "unverified", requested: null, reported };
  return compareEffectiveMode(rules.ladder, rules.expected(config, turn), reported);
}

/** Called right before session/prompt. Throws (the turn fails) when the agent
 *  already reported a looser mode; logs an unverified one; and watches for a
 *  later looser report while the turn runs. */
export function armModeReadback(input: {
  support: { displayName: string; approvalModeReadback?: AcpModeReadback };
  session: object;
  config: AcpConfig;
  turn: SendTurnInput;
  isCurrent: () => boolean;
  log: (readback: Readback) => void;
  stop: (message: string) => void;
}): void {
  const { support, session, config, turn } = input;
  const state = stateOf(session);
  const now = approvalReadbackFor(support, config, turn, state.reported);
  if (now.status === "looser") throw new Error(looserModeMessage(support.displayName, now));
  if (now.status === "unverified") input.log(now);
  state.onReported = () => {
    if (!input.isCurrent()) return;
    const later = approvalReadbackFor(support, config, turn, state.reported);
    input.log(later);
    if (later.status === "looser") input.stop(looserModeMessage(support.displayName, later));
  };
}
