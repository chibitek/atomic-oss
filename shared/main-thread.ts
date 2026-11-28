/** A bot's main conversation is what clients that predate WireTask.usedAt
 * open the bot on; the server still keeps one (`mainThreadId`) for them.
 * Newer clients open the conversation used most recently instead
 * (shared/opening-thread.ts). */
export type MainThreadCandidate = {
  threadId: string;
  routineRunId?: string;
  openedBy?: unknown;
  archivedAt?: number;
};

/** A conversation the person started and still has open: not a routine run,
 * not a thread another bot opened, not archived. */
export function mainThreadEligible(task: MainThreadCandidate): boolean {
  return !task.routineRunId && !task.openedBy && task.archivedAt === undefined;
}
