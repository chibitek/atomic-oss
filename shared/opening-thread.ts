import { mainThreadEligible } from "./main-thread.ts";

export type OpeningCandidate = {
  threadId: string;
  createdAt?: number;
  updatedAt?: number;
  usedAt?: number;
  routineRunId?: string;
  openedBy?: unknown;
  archivedAt?: number;
};

/** Where opening a bot lands, on every device: the conversation the person
 * used most recently, meaning the newest `usedAt` (they opened it or wrote
 * in it, anywhere). Archived threads and routine runs never count. Until a
 * bot has a used thread (a computer that predates usedAt, or nothing opened
 * since it began tracking), the newest conversation the person started
 * stands in, never one another bot opened. Undefined: nothing qualifies, so
 * the bot opens as it stands. iOS mirrors this in `Bot.openingThreadId`. */
export function openingThreadId(bot: { tasks?: readonly OpeningCandidate[] }): string | undefined {
  const open = (bot.tasks ?? []).filter((task) => !task.routineRunId && task.archivedAt === undefined);
  const used = open.filter((task) => task.usedAt !== undefined);
  const pool = used.length ? used : open.filter(mainThreadEligible);
  const stamp = (task: OpeningCandidate) => (used.length ? task.usedAt : task.updatedAt ?? task.createdAt) ?? 0;
  let latest: OpeningCandidate | undefined;
  // tasks arrive newest first, so a tie keeps the newer thread
  for (const task of pool) if (!latest || stamp(task) > stamp(latest)) latest = task;
  return latest?.threadId;
}
