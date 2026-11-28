// Messages typed while the bot works. They wait in the editor, removable, and
// go one at a time, oldest first, each after the previous turn settles. The
// server would steer them into the running turn instead, which cannot be
// taken back, so the editor holds them.

import type { ChatStatus } from "./chat-model";

export interface Queued<A> {
  id: string;
  text: string;
  attachments: A[];
}

/** What a queued chip shows: the first line, shortened, or the files it carries. */
export function queuedPreview(text: string, attachmentLabels: readonly string[], max = 60): string {
  const line = text.trim().split("\n")[0]!.trim();
  const base = line || attachmentLabels.join(", ") || "Message";
  return base.length > max ? `${base.slice(0, max - 1).trimEnd()}…` : base;
}

export function enqueue<A>(queue: readonly Queued<A>[], item: Queued<A>): Queued<A>[] {
  if (!item.text.trim() && !item.attachments.length) return [...queue];
  return [...queue, item];
}

export function removeQueued<A>(queue: readonly Queued<A>[], id: string): Queued<A>[] {
  return queue.filter((item) => item.id !== id);
}

/** Whether a message typed now waits instead of going straight to the bot. */
export function holdsSends(status: ChatStatus, hasThread: boolean): boolean {
  return hasThread && (status === "working" || status === "needs-person");
}

/** After a turn ends: the next message to send, if the ending lets the queue go on. */
export function nextQueued<A>(queue: readonly Queued<A>[], ended: ChatStatus | "interrupted"): { next?: Queued<A>; rest: Queued<A>[] } {
  if (ended === "interrupted" || ended === "working" || ended === "needs-person" || !queue.length) return { rest: [...queue] };
  const [next, ...rest] = queue;
  return { next, rest };
}

/** A stopped turn hands the queued texts back to the composer, oldest first, before what is typed there. */
export function restoredDraft(queued: readonly string[], draft: string): string {
  return [...queued.map((text) => text.trim()), draft.trim()].filter(Boolean).join("\n\n");
}
