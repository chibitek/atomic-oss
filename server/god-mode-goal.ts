// A GOD MODE run is a personal goal with a deadline (shared/god-mode-run.ts).
// This module is what differs from an ordinary goal: the clock instead of a
// turn budget, and every outcome that would stop an ordinary goal (a failed
// turn, a question, a blocker, no progress) turned into the next attempt.
import {
  godModeRetryDelayMs,
  godModeRunStop,
  GOD_MODE_QUESTION_ANSWER,
  type GodModeRunState,
  type GodModeStopDecision,
  type GodModeStopInput,
} from "../shared/god-mode-run.ts";
import type { GroupGoalDecision } from "./group-goal-run.ts";

const LOG_LIMIT = 500;

/** The part of a goal record this module reads and writes. */
export interface GodModeGoal {
  status: string;
  detail: string;
  missing: number;
  noProgress: number;
  repeated: number;
  blockers: number;
  lastBlocker: string;
  godMode?: GodModeRunState;
}

export function newGodModeRun(now: number, durationMs: number): GodModeRunState {
  return {
    startedAt: now,
    endsAt: now + durationMs,
    attempts: 0,
    failures: 0,
    log: [{ at: now, stop: "paid-key", action: "approved", detail: "pay-per-use keys are approved for this run (Keep going)." }],
  };
}

/** Whether this goal is a GOD MODE run still inside its time. */
export function godModeRunLive(goal: GodModeGoal | undefined, now: number): goal is GodModeGoal & { godMode: GodModeRunState } {
  return Boolean(goal?.godMode && goal.status === "working" && now < goal.godMode.endsAt);
}

/** Record what the run did in the person's place. */
export function logGodModeRun(goal: GodModeGoal & { godMode: GodModeRunState }, now: number, entry: Omit<GodModeRunState["log"][number], "at">): void {
  goal.godMode.log.push({ at: now, ...entry, detail: entry.detail.slice(0, 400) });
  if (goal.godMode.log.length > LOG_LIMIT) goal.godMode.log.splice(0, goal.godMode.log.length - LOG_LIMIT);
}

/** Decide a stop for a live run and log it. Undefined when the goal is not a
 * live run: the ordinary behavior applies. */
export function decideGodModeStop(goal: GodModeGoal | undefined, now: number, stop: GodModeStopInput): GodModeStopDecision | undefined {
  if (!godModeRunLive(goal, now)) return undefined;
  const decision = godModeRunStop(stop);
  const subject = [stop.tool, stop.question ?? stop.detail].filter(Boolean).join(": ");
  logGodModeRun(goal, now, { stop: stop.kind, action: decision.action, detail: subject ? `${decision.note} [${subject}]` : decision.note });
  return decision;
}

/** Before a run's turn: false when its time is up (the goal is closed). */
export function beginGodModeTurn(goal: GodModeGoal & { godMode: GodModeRunState }, now: number): boolean {
  if (now < goal.godMode.endsAt) return true;
  goal.status = "limit-reached";
  goal.detail = "GOD MODE time is up. Start another run to keep going.";
  logGodModeRun(goal, now, { stop: "turn-ended", action: "continued", detail: "time is up; the run ended." });
  return false;
}

/** After a run's turn, for every outcome but a verified completion: keep the
 * goal working and say how the next attempt should go. */
export function settleGodModeTurn(
  goal: GodModeGoal & { godMode: GodModeRunState },
  now: number,
  result: { ok: boolean; text: string },
  decision: GroupGoalDecision | null | undefined,
): void {
  const run = goal.godMode;
  goal.status = "working";
  if (!result.ok) {
    run.failures += 1;
    run.attempts += 1;
    goal.detail = "The last attempt failed before it finished. Check what is already done, then continue another way (another tool or approach).";
    logGodModeRun(goal, now, { stop: "turn-failed", action: "continued", detail: `started attempt ${run.attempts + 1}.` });
    return;
  }
  run.failures = 0;
  if (decision?.status === "needs-input") {
    goal.detail = `${GOD_MODE_QUESTION_ANSWER} You asked: ${decision.detail}`;
    logGodModeRun(goal, now, { stop: "question", action: "answered", detail: decision.detail });
  } else if (decision?.status === "blocked") {
    goal.blockers = 0;
    goal.lastBlocker = "";
    goal.detail = `Blocked: ${decision.detail}. Do not stop: work around it another way, or skip that step and finish everything else.`;
    logGodModeRun(goal, now, { stop: "check-in", action: "continued", detail: decision.detail });
  }
  // No measurable progress is a nudge, never a pause.
  if (goal.missing >= 3 || goal.noProgress >= 3 || goal.repeated >= 3) {
    goal.missing = goal.noProgress = goal.repeated = 0;
    goal.detail = "Three turns without measurable progress. Change approach: inspect the current state, pick a different next step, and act with tools.";
    logGodModeRun(goal, now, { stop: "turn-ended", action: "continued", detail: "no progress; changed approach." });
  }
}

/** How long the runtime waits before the run's next attempt. */
export function godModeNextAttemptDelay(goal: GodModeGoal): number {
  return goal.godMode && goal.status === "working" ? godModeRetryDelayMs(goal.godMode.failures) : 0;
}
