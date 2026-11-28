// The Chats view's conversation list: one row per bot and per group chat,
// ordered by its most recent activity, the way a messaging app lists chats.
// Threads live inside the chat (the header's thread switcher), so a row
// folds every thread of its owner into one preview and one status.
// Pure, so ordering and aggregation are testable without a store.
import type { ThreadPreviewRole } from "../../shared/thread-preview";

type Activity = "working" | "waiting-on-you" | "idle" | "no-signal" | "dead";

export type RecentTask = {
  threadId: string;
  title: string;
  createdAt?: number;
  updatedAt?: number;
  lastPreview?: string;
  lastRole?: ThreadPreviewRole;
  routineRunId?: string;
  archivedAt?: number;
  closedBy?: unknown;
  activity?: Activity;
  busy?: boolean;
  unread?: boolean;
};

export type RecentBot = {
  id: string;
  name: string;
  threadId: string;
  hidden?: boolean;
  activity?: Activity;
  busy?: boolean;
  unread?: boolean;
  tasks?: RecentTask[];
};

export type RecentGroup = {
  id: string;
  name: string;
  threadId: string;
  createdAt: number;
  dm?: boolean;
  unread: boolean;
  working?: boolean;
  busyBotId?: string | null;
  tasks?: Array<Pick<RecentTask, "threadId" | "title" | "createdAt" | "updatedAt" | "lastPreview" | "lastRole">>;
};

export type RecentConversation = {
  /** Unique across bots and rooms: one row per owner. */
  key: string;
  kind: "bot" | "room";
  ownerId: string;
  ownerName: string;
  /** The owner's most recent thread: the one a click opens. */
  threadId: string;
  /** That thread's title. */
  title: string;
  /** The last thing said in that thread, or its title when the server has no excerpt. */
  preview: string;
  previewRole?: ThreadPreviewRole;
  previewIsTitle: boolean;
  updatedAt: number;
  /** The most recent thread is already the owner's selected thread. */
  active: boolean;
  /** Any of the owner's threads. */
  unread: boolean;
  waiting: boolean;
  working: boolean;
  queued: boolean;
};

/** Newest message, else creation; the same rule as the thread tree
 * (SidebarThreadRow's threadRecency), so both lists agree on order. */
function recency(task: { updatedAt?: number; createdAt?: number }): number {
  if (typeof task.updatedAt === "number" && Number.isFinite(task.updatedAt)) return task.updatedAt;
  if (typeof task.createdAt === "number" && Number.isFinite(task.createdAt)) return task.createdAt;
  return 0;
}

type Thread = Pick<RecentTask, "threadId" | "title" | "createdAt" | "updatedAt" | "lastPreview" | "lastRole">;

/** Newest by recency; equal stamps keep the first in stored order. */
function newest<T extends Thread>(threads: readonly T[]): T | undefined {
  let best: T | undefined;
  for (const thread of threads) if (!best || recency(thread) > recency(best)) best = thread;
  return best;
}

/** One row per visible bot and per group chat, newest activity first.
 * Routine runs never count (their receipt is the way in). Archived and
 * bot-closed threads do not set the preview or the order unless they need
 * the person right now. Bot-to-bot direct messages are not the person's
 * conversations. Owners in `exclude` (the pinned grid) are left out. */
export function recentConversations({
  bots,
  groups,
  queued = {},
  untitled = "",
  exclude,
}: {
  bots: readonly RecentBot[];
  groups: readonly RecentGroup[];
  queued?: Record<string, readonly unknown[] | undefined>;
  /** Title for a legacy bot that carries no task list. */
  untitled?: string;
  exclude?: ReadonlySet<string>;
}): RecentConversation[] {
  const rows: RecentConversation[] = [];
  for (const bot of bots) {
    if (bot.hidden || exclude?.has(bot.id)) continue;
    const tasks = (bot.tasks ?? [{ threadId: bot.threadId, title: untitled }]).filter((task) => !task.routineRunId);
    let waiting = false;
    let working = false;
    let unread = false;
    let anyQueued = false;
    const listed: RecentTask[] = [];
    for (const task of tasks) {
      const active = task.threadId === bot.threadId;
      const activity = task.activity ?? (active ? bot.activity : undefined);
      const taskWaiting = activity === "waiting-on-you";
      const taskWorking = !taskWaiting && (activity === "working" || Boolean(task.busy ?? (active ? bot.busy : false)));
      const taskUnread = Boolean(task.unread ?? (active ? bot.unread : false));
      const taskQueued = Boolean(queued[task.threadId]?.length);
      waiting ||= taskWaiting;
      working ||= taskWorking;
      unread ||= taskUnread;
      anyQueued ||= taskQueued;
      const folded = task.archivedAt !== undefined || Boolean(task.closedBy);
      if (!folded || taskWaiting || taskWorking || taskUnread || taskQueued) listed.push(task);
    }
    // Everything folded away: the bot still has a row, on its selected thread.
    const latest = newest(listed)
      ?? tasks.find((task) => task.threadId === bot.threadId)
      ?? { threadId: bot.threadId, title: untitled };
    rows.push(row("bot", bot.id, bot.name, latest, bot.threadId, {
      waiting, working: !waiting && working, unread, queued: anyQueued,
    }, listed.length > 0));
  }
  for (const group of groups) {
    if (group.dm || exclude?.has(group.id)) continue;
    const tasks = group.tasks?.length ? group.tasks : [{ threadId: group.threadId, title: group.name, createdAt: group.createdAt }];
    // A room's live state belongs to the thread on screen (matches the
    // room's thread list); the others are quiet history until selected.
    const waiting = bots.find((bot) => bot.id === group.busyBotId)?.activity === "waiting-on-you";
    const busy = Boolean(group.working || group.busyBotId);
    const latest = newest(tasks)!;
    rows.push(row("room", group.id, group.name, latest, group.threadId, {
      waiting,
      working: busy && !waiting,
      unread: group.unread,
      queued: tasks.some((task) => Boolean(queued[task.threadId]?.length)),
    }, true));
  }
  return rows
    .map((conversation, index) => ({ conversation, index }))
    .sort((a, b) => b.conversation.updatedAt - a.conversation.updatedAt || a.index - b.index)
    .map((entry) => entry.conversation);
}

function row(
  kind: "bot" | "room",
  ownerId: string,
  ownerName: string,
  task: Thread,
  selectedThreadId: string,
  status: Pick<RecentConversation, "waiting" | "working" | "unread" | "queued">,
  hasActivity: boolean,
): RecentConversation {
  const excerpt = task.lastPreview?.trim();
  return {
    key: `${kind}:${ownerId}`,
    kind,
    ownerId,
    ownerName,
    threadId: task.threadId,
    title: task.title,
    preview: excerpt || task.title,
    previewRole: excerpt ? task.lastRole : undefined,
    previewIsTitle: !excerpt,
    updatedAt: hasActivity ? recency(task) : 0,
    active: task.threadId === selectedThreadId,
    ...status,
  };
}

/** Search in the Chats view narrows the list by who, what, and what was said. */
export function conversationMatches(conversation: RecentConversation, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return [conversation.ownerName, conversation.title, conversation.preview]
    .some((text) => text.toLowerCase().includes(needle));
}
