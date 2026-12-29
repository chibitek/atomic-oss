// The quota page a subscription sends as its reply ("Usage Limit Reached /
// You have reached your current quota for this period. Your limit will reset
// in 5 days, 12 hours.") and the markdown or emoji a provider may put in front
// of it, read for the failover gate (server/engine-failover.ts). Kept out of
// engine-failure.ts, which classifies errors; this reads replies.
import { mayBeReplyFailure, REPLY_FAILURE_MAX_CHARS, replyEngineFailure, statedReset, type EngineFailure } from "./engine-failure.ts";

/** Markdown, quote marks or emoji a provider puts in front of its words ("**Usage Limit Reached**", "## ⚠️ Usage Limit Reached"). */
export const undecorated = (text: string): string => text.replace(/^(?:[\s>#*_~\-\p{Extended_Pictographic}]|\u200d|\ufe0f)+/u, "");

// Anchored to the whole reply, so an answer that talks about usage limits is never read as one.
// Also covers mid-turn provider stop walls (e.g. Cursor's "Add a payment method to continue" or
// Codex's "You hit your spend cap...") that a subscription emits as the next reply piece.
const QUOTA_PAGE = /^(?:usage limit reached\b[\s\S]*\b(?:quota|limit will reset|resets? (?:in|at|on))\b|(?:please\s+)?add a payment method(?:\s+to\s+continue)?[.!]?$|(?:you hit your spend cap|you've hit your limit)\b[\s\S]*\b(?:spend cap|continue|resets?|limit)\b)/i;
const QUOTA_PAGE_HEADS = ["usage limit reached", "add a payment method", "please add a payment method", "you hit your spend cap", "you've hit your limit"] as const;

/** replyEngineFailure for a reply that may open with decoration (the caller checks no tools ran). */
export const decoratedReplyFailure = (text: string, now = Date.now()): EngineFailure | null => replyEngineFailure(undecorated(text.trim()), now);

/** mayBeReplyFailure for a reply that may open with decoration; decoration alone counts. */
export const mayBeDecoratedReplyFailure = (text: string): boolean => mayBeReplyFailure(undecorated(text));

/** The quota page as a whole reply, wherever it falls in a turn: after the
 * agent said something or ran tools too, because a subscription that runs out
 * mid-turn sends its page as the next piece of the reply. Narrower than
 * replyEngineFailure on purpose: only this page, anchored to the whole reply. */
export function quotaPageReply(text: string, now = Date.now()): EngineFailure | null {
  const reply = undecorated(text.trim());
  if (!reply || reply.length > REPLY_FAILURE_MAX_CHARS || !QUOTA_PAGE.test(reply)) return null;
  return { kind: "usage_limited", ...statedReset(reply, now) };
}

/** Whether text streamed so far could still turn out to be the quota page:
 * it is a start of its head, or begins with it. Decoration alone counts. */
export function mayBeQuotaPage(text: string): boolean {
  if (!text.trim()) return false;
  const head = undecorated(text.trimStart()).toLowerCase();
  return !head || QUOTA_PAGE_HEADS.some((h) => h.startsWith(head) || head.startsWith(h));
}
