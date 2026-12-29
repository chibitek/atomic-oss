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

/** First retry waits this long; every later retry doubles it, up to the ceiling. */
export const VISIBLE_READ_RETRY_BASE_MS = 3_000;
export const VISIBLE_READ_RETRY_MAX_DELAY_MS = 60_000;
/** Retries after the first attempt. Once they are spent the acknowledgement
 * stops until the effect restarts (the conversation changes, becomes unread
 * again, or a reconnect restores an unread snapshot). */
export const VISIBLE_READ_MAX_RETRIES = 6;

type VisibleReadRequest = (path: string, init: RequestInit) => Promise<unknown>;

/** Delay before retry number `retry` (1-based): 3 s, 6 s, 12 s, 24 s, 48 s, then 60 s. */
export function visibleReadRetryDelayMs(retry: number): number {
  const exponent = Math.max(0, Math.min(retry - 1, 30));
  return Math.min(VISIBLE_READ_RETRY_BASE_MS * 2 ** exponent, VISIBLE_READ_RETRY_MAX_DELAY_MS);
}

/** A 4xx answer other than 408 (timeout) and 429 (rate limited) will not
 * change by asking again: a deleted thread stays 404, a refused session stays
 * 401/403. Everything else (network failure, client timeout with status 0,
 * 5xx) may be temporary. */
export function isRetryableVisibleReadError(error: unknown): boolean {
  const status = typeof error === "object" && error !== null && "status" in error
    ? (error as { status: unknown }).status
    : undefined;
  if (typeof status !== "number" || status === 0) return true;
  if (status === 408 || status === 429) return true;
  return !(status >= 400 && status < 500);
}

/** POST the read acknowledgement, retrying a failed attempt with bounded
 * exponential backoff and a retry cap. Returns a cancel function that stops
 * any pending retry and ignores an in-flight answer. */
export function acknowledgeVisibleRead(
  path: string,
  threadId: string,
  request: VisibleReadRequest,
  options: { maxRetries?: number } = {},
): () => void {
  const maxRetries = options.maxRetries ?? VISIBLE_READ_MAX_RETRIES;
  let cancelled = false;
  let retries = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const acknowledge = () => {
    retry = undefined;
    // The server broadcasts the cleared flag. Never clear approvals or
    // another conversation, and retry a failed acknowledgement while open.
    void request(path, { method: "POST", body: JSON.stringify({ threadId }) }).then(
      () => undefined,
      (error: unknown) => {
        if (cancelled || !isRetryableVisibleReadError(error)) return;
        if (retries >= maxRetries) return;
        retries += 1;
        retry = setTimeout(acknowledge, visibleReadRetryDelayMs(retries));
      },
    );
  };
  acknowledge();
  return () => {
    cancelled = true;
    clearTimeout(retry);
    retry = undefined;
  };
}

export function useReadVisibleConversation(
  state: AppState,
  request: VisibleReadRequest,
): void {
  const target = visibleReadTarget(state);
  const path = target?.path;
  const threadId = target?.threadId;
  useEffect(() => {
    if (!path || !threadId) return;
    // Each run starts a fresh retry budget; cleanup (unmount, chat change,
    // the conversation turning read) cancels the previous run.
    return acknowledgeVisibleRead(path, threadId, request);
  }, [path, threadId, request]);
}
