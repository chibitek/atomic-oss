import { isRoutineProblemRun } from "../shared/routines.ts";
import type { RoutineRun } from "./routines.ts";

/** Cancels a deleted routine's queued runs and marks its failures seen, since
 * nothing is left to fix. Returns the runs it changed. */
export function settleDeletedRoutineRuns(runs: readonly RoutineRun[], routineId: string, now: number): RoutineRun[] {
  const changed: RoutineRun[] = [];
  for (const run of runs) {
    if (run.routineId !== routineId) continue;
    if (run.status === "queued") {
      run.status = "cancelled";
      run.attention = undefined;
      run.finishedAt = now;
    } else if (!run.seenAt && isRoutineProblemRun(run)) run.seenAt = now;
    else continue;
    changed.push(run);
  }
  return changed;
}

/** The runtime error says more than a generic stop reason does. */
export function turnFailureText(stopReason: string | null | undefined, runtimeError: string | undefined): string {
  const generic = stopReason === "error" || stopReason === "tool_error";
  return (generic ? runtimeError : undefined) ?? stopReason ?? runtimeError ?? "The bot did not complete this run";
}
