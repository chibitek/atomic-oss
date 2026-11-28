import { olderDisposition, readyStatus, type ReadyThread } from "../shared/ready-queue.ts";

/** The finished-result backlog sweep behind "Ready for you" (see the 30-day
 * rule in shared/ready-queue.ts). Pure: it only decides patches; the caller
 * applies them. Nothing is ever deleted. */
const SEEN_GRACE_MS = 10 * 60 * 1000;

export interface SweepTask extends ReadyThread {
  unread?: boolean;
  autoClosedAt?: number;
}

export type ReadyBacklogPatch = {
  threadId: string;
  reason: "seen" | "30-day";
  patch: { reviewedResultId: string } | { reviewedResultId: string; archivedAt: number; autoClosedAt: number };
};

/** Two things, in this order:
 *
 *  1. SEEN: a finished result whose thread is no longer unread was looked at
 *     (unread is set when the result lands and cleared when the person opens
 *     the thread), so it is marked reviewed. Opening a thread used to leave
 *     the result "unreviewed" forever, which is how the badge piled up.
 *  2. 30-DAY: a finished result still unreviewed after 30 days is archived
 *     (archivedAt) and marked reviewed, stamped `autoClosedAt` so it is
 *     closed once only. Unarchiving it restores the thread.
 *
 * Waiting approvals and questions are never closed here. */
export function planReadyBacklog(tasks: readonly SweepTask[], now: number): ReadyBacklogPatch[] {
  const out: ReadyBacklogPatch[] = [];
  for (const task of tasks) {
    if (task.routineRunId || task.archivedAt || task.autoClosedAt) continue;
    if (readyStatus(task) !== "ready" || !task.readyResult) continue;
    const resultId = task.readyResult.id;
    // The grace window keeps a result that is landing right now (its unread
    // flag is stamped a moment after the result) from reading as seen.
    if (task.unread === false && now - task.readyResult.at > SEEN_GRACE_MS) {
      out.push({ threadId: task.threadId, reason: "seen", patch: { reviewedResultId: resultId } });
    } else if (olderDisposition(task, now) === "auto-close") {
      out.push({ threadId: task.threadId, reason: "30-day", patch: { reviewedResultId: resultId, archivedAt: now, autoClosedAt: now } });
    }
  }
  return out;
}

/** What the sweep and "looked at" need from the store (server/store.ts). */
export interface ReadyStore {
  readonly bots: ReadonlyArray<{ id: string; tasks?: readonly SweepTask[] }>;
  taskByThread(botId: string, threadId: string): { readyResult?: { id: string }; reviewedResultId?: string } | undefined;
  patchTask(botId: string, threadId: string, patch: { unread?: boolean; reviewedResultId?: string; archivedAt?: number; autoClosedAt?: number }): unknown;
}

/** The person looked at a thread (opened it, or started a turn in it): it is
 * read, and a finished result in it counts as reviewed, so "Ready for you"
 * stops counting it. */
export function markThreadLooked(store: ReadyStore, botId: string, threadId: string): void {
  const task = store.taskByThread(botId, threadId);
  const reviewed = task?.readyResult && task.reviewedResultId !== task.readyResult.id ? { reviewedResultId: task.readyResult.id } : {};
  store.patchTask(botId, threadId, { unread: false, ...reviewed });
}

/** Apply planReadyBacklog to every bot now and every six hours. Nothing is
 * deleted: the 30-day rule only archives, and unarchiving restores. */
export function startReadyBacklogSweep(store: ReadyStore, log: (line: string) => void = console.warn): void {
  const sweep = () => {
    try {
      const now = Date.now();
      for (const bot of store.bots) for (const plan of planReadyBacklog(bot.tasks ?? [], now)) store.patchTask(bot.id, plan.threadId, plan.patch);
    } catch (error) {
      log(`ready backlog sweep failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  sweep();
  setInterval(sweep, 6 * 60 * 60_000).unref();
}
