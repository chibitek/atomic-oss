/** Shared ordering for the person's queue. Opening an approval never resolves it. */
export interface ReadyThread {
  threadId: string;
  title: string;
  createdAt: number;
  updatedAt?: number;
  busy?: boolean;
  activity?: string;
  routineRunId?: string;
  archivedAt?: number;
  readyResult?: { id: string; at: number };
  reviewedResultId?: string;
}
export function readyStatus(task: ReadyThread): 'waiting' | 'ready' | 'working' | 'other' {
  if (task.activity === 'waiting-on-you') return 'waiting';
  if (task.busy || task.activity === 'working') return 'working';
  if (task.readyResult && task.readyResult.id !== task.reviewedResultId) return 'ready';
  return 'other';
}
export function readyQueue<T extends ReadyThread>(threads: readonly T[]): T[] {
  const rank = { waiting: 0, ready: 1, working: 2, other: 3 };
  // Archived threads are put away: they never belong in the queue.
  return threads.filter(task => !task.routineRunId && !task.archivedAt && !/^(Team incidents|Primary Bot sweeps)$/i.test(task.title))
    .slice().sort((a, b) => rank[readyStatus(a)] - rank[readyStatus(b)] ||
      (b.readyResult?.at ?? b.updatedAt ?? b.createdAt) - (a.readyResult?.at ?? a.updatedAt ?? a.createdAt) || a.threadId.localeCompare(b.threadId));
}

/** THE 30-DAY RULE (mirrored in ios/Sources/CompanionCore/ReadyQueue30Day.swift)
 *
 * An item "needs the person" when it is `waiting` (an approval or question)
 * or `ready` (a finished result nobody reviewed). Its age is the time of the
 * result (or of the question's last activity), never its creation time.
 * Once an item is older than OLDER_ITEM_DAYS it is checked, never counted:
 *
 *  - `ready`   → "auto-close": the result is informational, finished or
 *                superseded; nothing is asked of the person. It is archived
 *                and marked reviewed (never deleted; restorable by
 *                unarchiving). See server/ready-sweep.ts.
 *  - `waiting` → "roll-up": it may still need an action, so it stays, folded
 *                with its peers into ONE "Older items" entry that counts as
 *                one item, not N.
 *  - anything else (working, idle conversation) is untouched.
 */
export const OLDER_ITEM_DAYS = 30;
export const OLDER_ITEM_MS = OLDER_ITEM_DAYS * 24 * 60 * 60 * 1000;

export type OlderDisposition = 'keep' | 'auto-close' | 'roll-up';

export function itemTime(task: ReadyThread): number {
  return task.readyResult?.at ?? task.updatedAt ?? task.createdAt;
}

export function olderDisposition(task: ReadyThread, now: number): OlderDisposition {
  if (task.routineRunId || task.archivedAt) return 'keep';
  if (now - itemTime(task) <= OLDER_ITEM_MS) return 'keep';
  const status = readyStatus(task);
  if (status === 'ready') return 'auto-close';
  if (status === 'waiting') return 'roll-up';
  return 'keep';
}

/** The queue split for display: recent entries as-is, older waiting items folded. */
export function splitOlder<T extends ReadyThread>(queue: readonly T[], now: number): { recent: T[]; older: T[] } {
  const recent: T[] = [];
  const older: T[] = [];
  for (const task of queue) (olderDisposition(task, now) === 'roll-up' ? older : recent).push(task);
  return { recent, older };
}

/** What the "Ready for you" badge counts: waiting + ready only (not idle
 * conversations, not working), with every older waiting item as ONE entry.
 * Pass the result to badgeText() for the "10+" cap. */
export function readyBadgeCount(threads: readonly ReadyThread[], now: number): number {
  const { recent, older } = splitOlder(readyQueue(threads), now);
  const needs = recent.filter(task => {
    const status = readyStatus(task);
    return (status === 'waiting' || status === 'ready') && olderDisposition(task, now) !== 'auto-close';
  }).length;
  return needs + (older.length > 0 ? 1 : 0);
}

/** Re-exported so the web app reads the queue and its badge from one place. */
export { badgeText } from "./badge-count.ts";
