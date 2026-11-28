// Checks a live comment from the model before it is shown (spec, "Code
// style": model output is parsed and validated in code). A reply is a short
// comment, optionally ending in one claim line; a claim whose quote is not in
// the transcript, or whose verdict is not one of the three words, is dropped.
import type { WatchClaim, WatchVerdict } from "../../shared/watch-along.ts";

export const COMMENT_MAX_CHARS = 700;
const REASON_MAX_CHARS = 240;
const QUOTE_MIN_WORDS = 3;
const VERDICTS: readonly WatchVerdict[] = ["solid", "plausible", "nonsense"];

const CLAIM_LINE = /^\s*CLAIM:\s*["“](.+?)["”]\s*\|\s*([a-z]+)\s*\|\s*(.+?)\s*$/i;

export type CommentVerdict =
  | { kind: "skip" }
  | { kind: "invalid"; reason: "empty" | "too-long" }
  | { kind: "comment"; text: string; claim?: WatchClaim };

const words = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}%]+/gu, " ").trim();

/** Parse a claim line; null when it does not hold up. */
export function parseClaim(line: string, transcript: string): WatchClaim | null {
  const match = CLAIM_LINE.exec(line);
  if (!match) return null;
  const quote = match[1]!.trim();
  const verdict = match[2]!.toLowerCase() as WatchVerdict;
  const reason = match[3]!.trim();
  if (!VERDICTS.includes(verdict) || !reason || reason.length > REASON_MAX_CHARS) return null;
  const normalized = words(quote);
  if (normalized.split(" ").length < QUOTE_MIN_WORDS || !` ${words(transcript)} `.includes(` ${normalized} `)) return null;
  return { quote, verdict, reason };
}

export function checkComment(reply: string, transcript: string): CommentVerdict {
  const trimmed = reply.trim();
  if (/^skip\.?$/i.test(trimmed)) return { kind: "skip" };
  const lines = trimmed.split("\n");
  const last = lines.at(-1) ?? "";
  const hasClaimLine = /^\s*CLAIM:/i.test(last);
  const claim = hasClaimLine ? parseClaim(last, transcript) : null;
  const text = (hasClaimLine ? lines.slice(0, -1) : lines).join("\n").trim();
  if (!text) return { kind: "invalid", reason: "empty" };
  if (text.length > COMMENT_MAX_CHARS) return { kind: "invalid", reason: "too-long" };
  return claim ? { kind: "comment", text, claim } : { kind: "comment", text };
}
