import type { WatchLiveState } from "../../../shared/watch-along";
import type { Message } from "@/state/store";

/** A Watch-Along comment or summary is shown only once the server has
 * checked it (`watch.shown`). Until then, and when it fails, the messages of
 * that call (its text and any tool rows) stay out of the feed. */
export function hiddenInWatchFeed(message: Message): boolean {
  if (message.role !== "bot") return false;
  if (message.watch) return message.watch.kind !== "answer" && !message.watch.shown;
  // A comment turn's partial text kept by an engine switch carries only the
  // hidden prompt's id (server/index.ts, startTurn `watch`).
  return Boolean((message as { requestMessageId?: string }).requestMessageId?.startsWith("watch-"));
}

/** The newest comment the feed shows, for the polite live region. */
export function latestShownComment(messages: readonly Message[]): Message | undefined {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === "bot" && message.watch?.kind === "comment" && message.watch.shown) return message;
  }
  return undefined;
}

/** The answer to the question `questionId` has landed: a bot reply after it
 * in the thread, and the turn is over. */
export function answerLanded(messages: readonly Message[], questionId: string, busy: boolean): boolean {
  if (busy) return false;
  const at = messages.findIndex((message) => message.id === questionId);
  return at >= 0 && messages.slice(at + 1).some((message) => message.role === "bot" && message.kind === "text");
}

/** The budget chip's numbers: live calls against the cap. */
export function budgetNumbers(state: WatchLiveState): { used: number; limit: number; warn: boolean } {
  return { used: state.budget.used.liveCalls, limit: state.budget.limits.liveCalls, warn: state.budget.warn };
}
