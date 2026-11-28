import { useEffect } from "react";
import type { AppState } from "./store";

/** Snapshots can restore an unread conversation without a select or bot event. */
export function visibleReadTarget(state: AppState): { path: string; threadId: string } | null {
  if (state.activeView !== "chat") return null;
  const bot = state.bots.find((candidate) => candidate.id === state.selectedId);
  if (bot) {
    if (bot.awaitingThreadSnapshot) return null;
    const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
    if (!(task ? task.unread : bot.unread)) return null;
    return { path: `/api/bots/${bot.id}/read`, threadId: bot.threadId };
  }
  const group = state.groups.find((candidate) => candidate.id === state.selectedId);
  return group?.unread ? { path: `/api/groups/${group.id}/read`, threadId: group.threadId } : null;
}

export function useReadVisibleConversation(
  state: AppState,
  request: (path: string, init: RequestInit) => Promise<unknown>,
): void {
  const target = visibleReadTarget(state);
  const path = target?.path;
  const threadId = target?.threadId;
  useEffect(() => {
    if (!path || !threadId) return;
    let cancelled = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const acknowledge = () => {
      // The server broadcasts the cleared flag. Never clear approvals or
      // another conversation, and retry a failed acknowledgement while open.
      void request(path, { method: "POST", body: JSON.stringify({ threadId }) }).catch(() => {
        if (!cancelled) retry = setTimeout(acknowledge, 3_000);
      });
    };
    acknowledge();
    return () => { cancelled = true; clearTimeout(retry); };
  }, [path, threadId, request]);
}
