// Transient-failure classification + capped backoff for turn drivers
// (plan v2 §3.4). Pure functions — no timers, no events — so the drivers
// keep owning process lifetime while sharing one policy: a provider hiccup
// (a short 429 with no quota words, 5xx, overloaded, reset) is retried on the
// same engine up to RETRY_MAX_RETRIES times, an auth or request-shape problem
// never is. A usage limit (quota or plan exhaustion, even sent as a 429) or a
// failed sign-in is final for the engine: the harness rests it and moves the
// turn to the next engine (server/engine-failover.ts).
import type { ProviderErrorCode } from "../contracts.ts";
import { isProviderSafetyBlock } from "../../shared/provider-safety.ts";
import { classifyEngineFailure } from "../engine-failure.ts";
export { isModelAccessRefused } from "../model-access-refusal.ts";

/** Retries after the first try (docs/chibitek/engine-tiers.md, "Automatic
 * failover"): two, with backoff. */
export const RETRY_MAX_RETRIES = 2;
/** Every launch of one turn on one engine: the first try plus the retries. */
export const RETRY_MAX_ATTEMPTS = RETRY_MAX_RETRIES + 1;

/** Backoff schedule before retry N (1-based): 1s, then 3s. The 8s step is the
 * cap a longer retry budget would hold at. */
export const BACKOFF_BASE_MS = [1_000, 3_000, 8_000] as const;

export type TransientReason =
  | "rate_limited"
  | "overloaded"
  | "server_error"
  | "connection_reset"
  | "timeout"
  | "credential_refresh";

/** Claude Code's report that another of its processes on the same login was
 * renewing the shared OAuth token at that moment, or died while doing it:
 * "Failed to refresh OAuth token: another Claude Code process is refreshing
 * it or exited mid-refresh. This is usually transient; retry in a minute,
 * and if it persists close other Claude Code processes or sign in again".
 * The sign-in itself is fine: the renewed token is on disk a moment later. */
export const CREDENTIAL_REFRESH_CONFLICT =
  /\bfailed to refresh (?:the )?oauth token\b[\s\S]{0,200}?\b(?:another claude code process|mid-refresh)\b/i;

/** Backoff before relaunching a turn that lost that race: long enough for
 * the process that won to write the new token, with wide jitter so turns
 * that lost together do not start again on the same tick and race again. */
export const CREDENTIAL_REFRESH_BACKOFF_MS = [4_000, 12_000] as const;

export function computeCredentialRefreshBackoff(attempt: number, random: () => number = Math.random): number {
  const base = CREDENTIAL_REFRESH_BACKOFF_MS[Math.min(Math.max(attempt, 0), CREDENTIAL_REFRESH_BACKOFF_MS.length - 1)];
  const jitter = base * 0.5;
  return Math.round(base - jitter + random() * jitter * 2);
}

/** An engine saying the model id it was handed is not one it offers. One
 * list for the retry classifier and for the ACP session/set_model fallback
 * (drivers/acp/core.ts), so a new phrasing is added in one place. */
const MODEL_REJECTION =
  /\bmodel not found\b|\b(?:unknown|unsupported|invalid|unrecognized|no such) model\b|\bdoes not exist for model\b|\brejected model\b|\bmodel(?: id)? (?:is )?(?:not (?:found|available|supported|allowed)|unknown|invalid)\b|\bmodel\s+["'`]?[\w./:@-]+["'`]?\s+(?:is|was|are)\s+(?:not|no longer)\s+(?:available|supported|found|allowed|offered|enabled)\b/i;

/** True when `error` is the engine refusing the model `requested` itself,
 * not a transport, auth or usage failure dressed up around it. */
export function isModelRejection(error: unknown, requested: string): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return MODEL_REJECTION.test(message) || (requested.length > 0 && message.includes(requested) && /\bmodel\b/i.test(message));
}

export type TerminalReason =
  | "auth_failed"
  | "usage_limited"
  | "unknown_model"
  | "invalid_request"
  | "not_found"
  | ProviderErrorCode
  | "terminal_exit"
  | "interrupted"
  | "unknown";

export interface ErrorClassification {
  transient: boolean;
  reason: string;
}

const TRANSIENT_PATTERNS: Array<{ pattern: RegExp; reason: TransientReason }> = [
  { pattern: /\b(?:429|rate.?limit|too many requests)\b/i, reason: "rate_limited" },
  { pattern: /\boverloaded\b|\bcapacity\b/i, reason: "overloaded" },
  { pattern: /\b5\d{2}\b|\binternal server error\b|\bbad gateway\b|\bservice unavailable\b/i, reason: "server_error" },
  {
    pattern:
      /\b(?:econnreset|econnrefused|epipe|etimedout|eai_again|connection reset|connection refused|socket hang up|network error|fetch failed)\b/i,
    reason: "connection_reset",
  },
  { pattern: /\btimeout(ed)?\b|\btimed? out\b/i, reason: "timeout" },
];

const TERMINAL_PATTERNS: Array<{ pattern: RegExp; reason: TerminalReason }> = [
  {
    pattern: /\b(?:40[13]|unauthorized|forbidden|invalid api key|missing bearer|authentication required|not logged in|logged out)\b/i,
    reason: "auth_failed",
  },
  { pattern: /\b402\b|\bquota\b|\bbilling\b|\bsubscription\b/i, reason: "usage_limited" },
  { pattern: MODEL_REJECTION, reason: "unknown_model" },
  { pattern: /\b400\b|\b422\b|\binvalid request\b|\bmalformed\b|\bunexpected status\b/i, reason: "invalid_request" },
  { pattern: /\b404\b|\bno such thread\b|\bthread gone\b/i, reason: "not_found" },
  // interrupt/cancel vocabulary from the drivers' own stop paths — a turn the
  // user stopped must never come back as an auto-retry
  { pattern: /\b(?:interrupted|cancelled by user)\b/i, reason: "interrupted" },
  { pattern: /\bcertificate[ _]verify[ _]failed\b/i, reason: "unknown" },
];

/** A CLI exit report, as drivers assemble it from a child process's close
 * event: the numeric exit code plus whatever stderr survived. */
interface CliExit {
  exitCode: number | null;
  stderr?: string;
}

/** A bare failure message, wrapped so the classifier's inputs stay named
 * domain values rather than unparsed primitives. */
interface FailureText {
  text: string;
}

/** The failure shapes drivers actually hand the classifier. */
type FailureInput = Error | CliExit | FailureText | null;

const messageOf = (err: FailureInput): string => {
  if (!err) return "";
  if (err instanceof Error) return `${err.message}${err.cause ? ` ${String(err.cause)}` : ""}`;
  if ("text" in err) return err.text;
  return [err.stderr ?? "", ""].join(" ").trim();
};

/** Classify a thrown error or a CLI exit into retry-worthy vs terminal.
 *
 * Exit-report shape: a nonzero exit with no error text is treated as
 * terminal (`terminal_exit`) — drivers only reach it after the CLI already
 * reported its own protocol-level failure. A signal kill (negative code) is
 * never retried either.
 */
export function classifyError(err: FailureInput): ErrorClassification {
  const text = messageOf(err);
  // A surrounding HTTP 5xx/429 must not replay a provider safety block.
  if (isProviderSafetyBlock(text)) return { transient: false, reason: "provider_safety" };
  // A lost token-renewal race is not a sign-in failure, whatever words
  // around it say: read it before the auth and usage patterns.
  if (CREDENTIAL_REFRESH_CONFLICT.test(text)) {
    if (err && "exitCode" in err && err.exitCode !== null && err.exitCode < 0) return { transient: false, reason: "interrupted" };
    return { transient: true, reason: "credential_refresh" };
  }
  // A usage limit often arrives as a 429 ("rate limit exceeded for plan",
  // Gemini's RESOURCE_EXHAUSTED, xAI's "Rate limited: ... subscription:
  // free-usage-exhausted"): retrying the same engine cannot help, so it is
  // read before the transient patterns. So is a sign-in failure. A short
  // rate limit ("sending requests too quickly", a plain 429) is retried.
  const failure = classifyEngineFailure(text);
  if (failure?.kind === "rate_limited") {
    if (err && "exitCode" in err && err.exitCode !== null && err.exitCode < 0) return { transient: false, reason: "interrupted" };
    return { transient: true, reason: "rate_limited" };
  }
  if (failure) return { transient: false, reason: failure.kind };
  if (err && "exitCode" in err) {
    const { exitCode: code } = err;
    if (code !== null && code < 0) return { transient: false, reason: "interrupted" };
    for (const { pattern, reason } of TRANSIENT_PATTERNS) {
      if (pattern.test(text)) return { transient: true, reason };
    }
    for (const { pattern, reason } of TERMINAL_PATTERNS) {
      if (pattern.test(text)) return { transient: false, reason };
    }
    return { transient: false, reason: "terminal_exit" };
  }
  for (const { pattern, reason } of TERMINAL_PATTERNS) {
    if (pattern.test(text)) return { transient: false, reason };
  }
  for (const { pattern, reason } of TRANSIENT_PATTERNS) {
    if (pattern.test(text)) return { transient: true, reason };
  }
  return { transient: false, reason: "unknown" };
}

/** Capped exponential delay with jitter, in milliseconds. Attempt 0 (the
 * first retry) waits ~1s, then ~3s, then ~8s; beyond that the cap holds.
 * Jitter stays within ±25% so tests can bound it and a thundering herd of
 * bots doesn't re-sync on the same tick. */
export function computeBackoff(attempt: number, random: () => number = Math.random): number {
  const base = BACKOFF_BASE_MS[Math.min(Math.max(attempt, 0), BACKOFF_BASE_MS.length - 1)];
  const jitter = base * 0.25;
  return Math.round(base - jitter + random() * jitter * 2);
}

/** A cancellable backoff sleep. An interrupt during the wait resolves at
 * once with "cancelled" — the caller settles the turn as interrupted
 * instead of relaunching, so no zombie process outlives the user's stop. */
export interface BackoffWait {
  promise: Promise<"elapsed" | "cancelled">;
  cancel: () => void;
}

export function interruptibleDelay(ms: number, signal?: AbortSignal): BackoffWait {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onCancel: (() => void) | null = null;
  const promise = new Promise<"elapsed" | "cancelled">((resolve) => {
    const settle = (result: "elapsed" | "cancelled") => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (onCancel) signal?.removeEventListener("abort", onCancel);
      onCancel = null;
      resolve(result);
    };
    onCancel = () => settle("cancelled");
    if (signal?.aborted) return settle("cancelled");
    timer = setTimeout(() => settle("elapsed"), Math.max(1, ms));
    timer.unref?.();
    signal?.addEventListener("abort", onCancel, { once: true });
  });
  return {
    promise,
    cancel: () => onCancel?.(),
  };
}
