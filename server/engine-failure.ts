// Why an engine refused a turn, when the answer is "not this engine for a
// while" (docs/chibitek/engine-tiers.md, "Automatic failover"): it is out of
// its usage allowance (`usage_limited`), it is not signed in any more
// (`auth_failed`), it went fully silent mid-turn and the driver's idle guard
// stopped it (`stalled`), or it is asking for a moment's pause
// (`rate_limited`: "sending requests too quickly", a plain 429 with no quota
// or plan words). The first three are final for that engine for a while, so
// the harness rests it and runs the turn on the next engine instead of
// retrying or failing it. A short rate limit is retried on the same engine
// by the drivers that retry (server/drivers/retry.ts); when the turn still
// fails on it, the engine rests for a few minutes and the turn moves the
// same silent way. A provider that refused the request itself with a bare
// "Bad Request" and no reason (`request_rejected`, Gemini through OpenCode
// when a tool schema it dislikes is mounted) rests that engine's model
// briefly: the same request would be refused again there, and another
// engine may well take it.
//
// Pure: the patterns are read from what each provider really says (Claude
// Code, the Anthropic API, Codex and the OpenAI API, xAI, Gemini, Kimi,
// Cursor, OpenCode), and a reset time is parsed when the message carries one
// (see "reset times" below for every phrasing read).
import type { ProviderErrorCode } from "./contracts.ts";
import { AUTH_STATUS, isModelAccessRefused } from "./model-access-refusal.ts";

export type EngineFailureKind = "usage_limited" | "auth_failed" | "stalled" | "rate_limited" | "request_rejected" | "provider_error";

export interface EngineFailure {
  kind: EngineFailureKind;
  /** When the provider says the allowance comes back (epoch ms), if it said. */
  resetAt?: number;
  /** The provider's own words for that reset ("resets 3pm
   * (America/New_York)"), bounded; set with resetAt. */
  resetText?: string;
  /** A usage allowance over a rolling window with no stated time ("Usage
   * resets over a rolling 24-hour window"): the window's length in ms. The
   * engine rests at most that long and is probed for room sooner. */
  windowMs?: number;
  /** An auth failure that signing in again cannot fix: the key itself
   * expired or was revoked. The account rests until the person replaces the
   * key (or a silent probe finds it working), not for a fixed cool-down. */
  permanent?: boolean;
}

/** resetAt and resetText, when the text states a reset; else, for a rolling
 * window, its length. */
export function statedReset(text: string, now = Date.now()): Pick<EngineFailure, "resetAt" | "resetText" | "windowMs"> {
  const reset = parseReset(text, now);
  if (reset) return { resetAt: reset.at, resetText: reset.text };
  const windowMs = rollingWindowMs(text);
  return windowMs ? { windowMs, resetText: rollingWindowPhrase(text) } : {};
}

/** The longest rolling window believed (weekly limits are the longest any
 * provider has). */
const MAX_WINDOW_MS = 7 * 24 * 60 * 60_000;
const ROLLING_WINDOW = /\brolling\s+(\d+(?:\.\d+)?)[\s-]*(minute|min|hour|hr|h|day|d|week|wk)s?\b(?:[\s-]*window)?|\b(\d+(?:\.\d+)?)[\s-]*(minute|min|hour|hr|h|day|d|week|wk)s?\s+rolling\s+window\b/i;

/** "resets over a rolling 24-hour window", "a 5-hour rolling window": the
 * window in ms, or undefined. */
export function rollingWindowMs(text: string): number | undefined {
  const m = ROLLING_WINDOW.exec(text);
  if (!m) return undefined;
  const amount = Number(m[1] ?? m[3]);
  const unit = (m[2] ?? m[4])!.toLowerCase();
  const scale = unit.startsWith("w") ? 7 * 24 * 60 * 60_000 : unit.startsWith("d") ? 24 * 60 * 60_000
    : unit.startsWith("h") ? 60 * 60_000 : 60_000;
  const ms = amount * scale;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, MAX_WINDOW_MS) : undefined;
}

function rollingWindowPhrase(text: string): string | undefined {
  const m = ROLLING_WINDOW.exec(text);
  if (!m) return undefined;
  const lead = /\b(?:usage\s+)?resets?\s+(?:over\s+)?(?:a\s+)?$/i.exec(text.slice(Math.max(0, m.index - 30), m.index));
  return resetPhrase(`${lead ? lead[0] : ""}${m[0]}`);
}

// Quota and plan exhaustion, even when the provider sends it as a 429 or
// prefixes it "Rate limited". xAI's Grok subscription, 2026-10-02:
//   "Rate limited: API error (status 429 Too Many Requests):
//    subscription:free-usage-exhausted: You've used all the included free
//    usage for model grok-4.7 for now. Usage resets over a rolling 24-hour
//    window — tokens (actual/limit): 1002819/1000000. Upgrade to a ..."
const USAGE_LIMITED: readonly RegExp[] = [
  /\b[\w-]*usage[-_ ]exhausted\b|\bfree[-_ ]usage\b/i,
  /\bused (?:up )?all (?:of )?(?:the |your )?(?:included|available|free|allotted)\b/i,
  /\bincluded (?:free )?usage\b|\busage resets\b|\busage (?:allowance|cap) (?:reached|exceeded|exhausted|hit)\b/i,
  /\bsubscription:[\w-]*(?:exhausted|limit|quota|exceeded|usage)[\w-]*/i,
  /\btokens? \(actual\/limit\)/i,
  // Claude Code: "Claude AI usage limit reached|1759348800",
  // "5-hour limit reached ∙ resets 3pm", "You've hit your limit · resets 9pm (America/Los_Angeles)";
  // Codex: "You've hit your usage limit. Upgrade to Pro ... or try again in 2 days 4 hours";
  // Cursor: "You've hit your usage limit for this month".
  /\busage limit\b/i,
  /\bhit your (?:[\w-]+ )?limit\b/i, // \"hit your 5-hour limit · resets 3:50am\" (Claude Code, 2026-11-22)
  /\b(?:5-hour|five-hour|hourly|weekly|daily|monthly|session|opus|sonnet) (?:usage )?limit (?:reached|exceeded|hit)\b/i,
  /\blimit reached\b[^.]*\breset/i,
  // OpenAI API: "You exceeded your current quota, please check your plan and billing details." (insufficient_quota);
  // Kimi: "exceeded_current_quota_error: ... suspended due to insufficient balance".
  /\bexceeded (?:your )?(?:current )?quota\b/i,
  /\binsufficient_quota\b|\bexceeded_current_quota/i,
  /\brate limit exceeded for (?:your |this )?plan\b/i,
  /\bplan limit\b|\blimit (?:of|for) your (?:plan|subscription)\b/i,
  // Anthropic API: "Your credit balance is too low to access the Anthropic API."
  // xAI: "Your team ... has either used all available credits or reached its monthly spending limit."
  /\bcredit balance (?:is )?too low\b|\binsufficient (?:\w+ )?(?:credits?|balance|funds)\b|\b(?:out|run out) of (?:usage )?credits\b/i,
  /\bused all (?:available |of your )?credits\b|\bno credits? (?:left|remaining)\b|\bspending limit\b/i,
  /\bexhausted your (?:\w+ )?quota\b/i,
  /\bquota\b[^.]{0,60}\b(?:exceeded|exhausted|reached|used up)\b|\b(?:exceeded|exhausted|reached)\b[^.]{0,40}\bquota\b/i,
  /\bQUOTA_EXCEEDED\b|\busage_limit_reached\b|\busageLimitExceeded\b/,
  /\b402\b|\bpayment required\b/i,
  // A plan's upsell on a 429 is a plan limit, not a moment's pause.
  /\b429\b[\s\S]*\bupgrade (?:to|your)\b|\bupgrade (?:to|your)\b[\s\S]*\b429\b/i,
];

// Gemini's RESOURCE_EXHAUSTED is a quota ("[429 Too Many Requests] Resource
// has been exhausted (e.g. check quota).") unless it says it is about speed:
// "Some resource has been exhausted: You are sending requests too quickly".
const EXHAUSTED: readonly RegExp[] = [
  /\bRESOURCE_EXHAUSTED\b|\bresource has been exhausted\b/i,
];

// A moment's pause, not an allowance: "You are sending requests too
// quickly", a plain 429 / "Too Many Requests" / "rate limited" with no quota
// or plan words. Retried on the same engine where the driver retries.
const TOO_FAST: readonly RegExp[] = [
  /\btoo quickly\b|\btoo fast\b|\btoo frequently\b|\bslow down\b|\brequests? per (?:second|minute)\b|\bconcurren(?:t|cy) (?:request )?limit\b/i,
];
const RATE_LIMITED: readonly RegExp[] = [
  ...TOO_FAST,
  /\b429\b|\btoo many requests\b|\brate[- _]?limit(?:ed|ing)?\b|\bthrottl(?:ed|ing)\b/i,
];

// A credential that is dead for good: the key expired, was revoked or
// disabled. OpenCode Zen, 2026-10-19, as a JSON-RPC internal error:
//   "Internal error: This API key has expired. Create a new API key in
//    OpenCode Console and replace it in your client or secret store.
//    Signing in again will not renew this key."
const CREDENTIAL_DEAD: readonly RegExp[] = [
  /\b(?:api[ _-]?)?key (?:has |is |was )?(?:been )?(?:expired|revoked|disabled|deactivated|deleted)\b/i,
  /\b(?:expired|revoked|disabled|deactivated|deleted) (?:api[ _-]?)?key\b/i,
  /\b(?:api_key_expired|key_expired|expired_api_key|revoked_api_key|api_key_revoked)\b/i,
  /\bsigning in again will not renew\b/i, /^Internal error: User not found\.? \(session\/prompt\b/, // OpenRouter's dead key, via OpenCode
];

/** Whether the text says the credential itself is dead (expired or revoked
 * key), which no retry or fresh sign-in fixes. */
export function isCredentialDead(text: string): boolean {
  return Boolean(text) && CREDENTIAL_DEAD.some((pattern) => pattern.test(text));
}

// Hermes can return this refusal as a successful assistant reply. Match the
// complete diagnostic, not an answer discussing an expired application login.
const LOGIN_EXPIRED_REPLY = /^Login expired [·∙] Run \/login to sign in again, or re-authenticate your [^\r\n]{1,80} profile\.?$/i;

const AUTH_FAILED: readonly RegExp[] = [
  LOGIN_EXPIRED_REPLY,
  ...CREDENTIAL_DEAD,
  // Claude Code: "Not logged in · Please run /login", "Login expired · Run /login ...", "Invalid API key · ...";
  // Anthropic API: 401 authentication_error "invalid x-api-key";
  // OpenAI: "Incorrect API key provided"; ACP agents: -32000 "Authentication required".
  ...AUTH_STATUS, // a 401/403 as a status or beside sign-in words, never a bare number
  /\bunauthori[sz]ed\b|\bunauthenticated\b|\bforbidden\b/i,
  /\bauthentication[_ ](?:error|failed|required)\b|\binvalid_credentials\b|\bAUTH_REQUIRED\b/i,
  /\b(?:invalid|incorrect)[ _-]?(?:x-)?api[ _-]?key\b|\bapi key (?:is )?(?:invalid|expired|revoked|not valid)\b/i,
  /\bnot (?:logged|signed) in\b|\b(?:logged|signed) out\b|\b(?:please )?run \/login\b|\b(?:login|sign-?in) (?:has )?expired\b|\bmissing bearer\b/i,
  /\b(?:token|session|credentials?) (?:has |have )?expired\b|\bexpired (?:token|session|credentials?)\b/i,
];

// The ACP driver's prompt idle guard: "<engine> went fully silent 180 s after
// the message and the turn was stopped." Drivers tag it structurally
// (runtime.error failure "stalled"); this reads the text form too.
const STALLED: readonly RegExp[] = [
  /\bwent fully silent\b[^.]{0,80}\bturn was stopped\b|\bGateway inaccessible\b/i, // the second: Hermes `acp` could not reach or start its gateway service, so it is not responding (2026-11-22)
];

// OpenCode's ACP answer when its provider's API returned a bare 400: the
// JSON-RPC internal error with the provider's status text and nothing else,
// formatted by the ACP driver as "Internal error: Bad Request (session/prompt,
// service: session, APIError)". Only that exact, reasonless shape: a 400
// that explains itself (a context overflow, a bad image) is the model's
// business, not the engine's.
const OPAQUE_REQUEST_REJECTION = /^Internal error: Bad Request \(session\/prompt\b/;

/** Whether an ACP prompt failed with a provider's reasonless 400. */
export function isOpaqueRequestRejection(message: string): boolean {
  return OPAQUE_REQUEST_REJECTION.test(message);
}

/** A usage limit, a failed sign-in, a stall or a short rate limit, read from
 * an engine's own error text; null for anything else (a hiccup, a bad
 * request, a model reply). Quota and plan words win over a 429: "Rate
 * limited: ... free-usage-exhausted" is a usage limit. */
export function classifyEngineFailure(text: string, now = Date.now()): EngineFailure | null {
  if (!text) return null;
  const tooFast = TOO_FAST.some((pattern) => pattern.test(text));
  if (USAGE_LIMITED.some((pattern) => pattern.test(text)) || (!tooFast && EXHAUSTED.some((pattern) => pattern.test(text)))) {
    return { kind: "usage_limited", ...statedReset(text, now) };
  }
  if (isCredentialDead(text)) return { kind: "auth_failed", permanent: true };
  if (isModelAccessRefused(text)) return { kind: "request_rejected" }; // the model rests, not the login
  if (AUTH_FAILED.some((pattern) => pattern.test(text))) return { kind: "auth_failed" };
  if (STALLED.some((pattern) => pattern.test(text))) return { kind: "stalled" };
  if (tooFast || RATE_LIMITED.some((pattern) => pattern.test(text))) {
    const reset = parseReset(text, now);
    return { kind: "rate_limited", ...(reset ? { resetAt: reset.at, resetText: reset.text } : {}) };
  }
  return null;
}

// Hermes returns billing and expired-login refusals as successful reply text.
const REPLY_FAILURE_HEADS = ["login expired", "error: nonretriableerror:", "billing or credits exhausted", "http 402:", "error: http 402:", "api error: http 402:", "usage limit reached"] as const;
const REPLY_FAILURE: readonly RegExp[] = [
  /^billing or credits exhausted\b|^usage limit reached\b[\s\S]*\b(?:quota|limit will reset|resets? (?:in|at|on))\b/i, // the second: a quota page as the reply (2026-10-26)
  // A bare "HTTP 402:" at the head counts only with the provider's own
  // billing words after it.
  /^(?:(?:api )?error:\s*)?http 402:[\s\S]*\b(?:positive balance|insufficient (?:\w+ )?(?:balance|credits?|funds)|add (?:credits|balance|funds)|top-?up|credits? (?:exhausted|depleted))\b/i,
];
/** A reply this long is an answer whatever it starts with. */
export const REPLY_FAILURE_MAX_CHARS = 2_000;

/** A usage limit, expired login or provider outage an agent delivered as its reply, or null (the caller checks no tools ran). */
export function replyEngineFailure(text: string, now = Date.now()): EngineFailure | null {
  const reply = text.trim();
  if (!reply || reply.length > REPLY_FAILURE_MAX_CHARS) return null;
  if (LOGIN_EXPIRED_REPLY.test(reply)) return { kind: "auth_failed" };
  if (/^error: nonretriableerror: provider error\b/i.test(reply)) return { kind: "provider_error" }; // Antigravity outage
  if (!REPLY_FAILURE.some((pattern) => pattern.test(reply))) return null;
  return { kind: "usage_limited", ...statedReset(reply, now) };
}

/** Whether a reply streamed so far could still turn out to be one of those
 * failures: it is a start of one of their heads, or begins with one. The
 * failover gate holds such text back until the reply is complete. */
export function mayBeReplyFailure(text: string): boolean {
  const head = text.trimStart().toLowerCase();
  if (!head) return true;
  return REPLY_FAILURE_HEADS.some((marker) => marker.startsWith(head) || head.startsWith(marker));
}

// What an agent's own log stream (ACP stderr) says when its provider refused
// the key: Hermes, for one, catches the 401, retries and falls back inside
// its own process and never answers the prompt, so without this the turn
// would sit until the idle guard. Deliberately narrower than AUTH_FAILED: a
// bare "401" or "forbidden" in a log is as likely a tool fetching a page.
const LOG_AUTH_FAILED: readonly RegExp[] = [
  /\b401\b[^\n]{0,160}\b(?:unauthori[sz]ed|authentication|api[ _-]?key|credentials?|invalid[ _-]token)\b/i,
  /\b(?:unauthori[sz]ed|authentication (?:error|failed)|invalid[ _-]api[ _-]key)\b[^\n]{0,160}\b401\b/i,
  /\b(?:invalid|incorrect)[ _-]?(?:x-)?api[ _-]?key\b|\bapi key (?:is )?(?:invalid|expired|revoked|not valid)\b/i,
  /\bauthentication_error\b|\binvalid_api_key\b|\binvalid_authentication\b/i,
  ...CREDENTIAL_DEAD,
];

/** The first line of an agent's log output that says its provider rejected
 * its credentials, or undefined. */
export function logAuthFailure(text: string): string | undefined {
  if (!text) return undefined;
  for (const line of text.split(/\r?\n/)) {
    if (LOG_AUTH_FAILED.some((pattern) => pattern.test(line))) return line.trim().slice(0, 300);
  }
  return undefined;
}

/** The structured codes drivers already report (ACP supports classify their
 * agents' JSON-RPC errors into ProviderErrorCode). */
export function engineFailureFromCode(code: ProviderErrorCode | undefined): EngineFailureKind | undefined {
  if (code === "invalid_credentials" || code === "inactive_subscription") return "auth_failed";
  if (code === "quota_or_region_restriction") return "usage_limited";
  return undefined;
}

/** Codex's app-server tags a failed turn with `codexErrorInfo`: a string
 * ("usageLimitExceeded", "unauthorized") or an object keyed by that name. */
export function engineFailureFromCodexInfo(info: unknown): EngineFailureKind | undefined {
  const name = typeof info === "string" ? info
    : info && typeof info === "object" && !Array.isArray(info) ? Object.keys(info)[0] : undefined;
  if (name === "usageLimitExceeded") return "usage_limited";
  if (name === "unauthorized") return "auth_failed";
  return undefined;
}


// ── reset times ─────────────────────────────────────────────────────────
//
// Every subscription harness says when its allowance comes back, each in its
// own words. The samples below are what the harnesses really print (read
// from their own source where it could be, or from their docs and our
// drivers' fakes); server/engine-failure.test.ts covers each one.
//
//   Claude Code   "Claude AI usage limit reached|1759348800" (epoch seconds),
//                 "5-hour limit reached ∙ resets 3pm", "You've hit your limit ·
//                 resets 9pm (America/Los_Angeles)", "Weekly limit reached ·
//                 resets Oct 3, 9am (Europe/Berlin)", a gateway's "spend limit
//                 reached (daily; resets 2026-08-08 00:00 UTC)"
//   Codex         "try again in 2 days 4 hours 12 minutes", "try again at 3:05
//                 PM", "try again at Sep 26th, 2026 3:05 PM", "15:05 on 26 Sep
//                 2026", and its backend's {"resets_at": <epoch>,
//                 "resets_in_seconds": N}
//   Gemini        "Usage limit reached for gemini-2.5-pro. Access resets at 3:45
//                 PM EDT." (Intl's short zone name: EDT, GMT+2), the API's
//                 "Please retry in 41.584278237s" / "500ms" and RetryInfo's
//                 "retryDelay": "41s"
//   Kimi          "resets in 2d 4h 30m", "resets at <time>"
//   APIs          "Retry-After: 120", ISO timestamps with a zone or offset
//
// A time of day is read in the zone the message names (an IANA name, UTC or
// GMT with an offset, a numeric offset, or a common abbreviation), else in
// this machine's own zone; with no date it is the next such time, and a
// weekday, "today", "tomorrow" or a calendar date may come before or after it.

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
/** A reported reset further out than this is not trusted (weekly limits are
 * the longest any provider reports). */
const MAX_RESET_AHEAD_MS = 8 * DAY_MS;
/** The provider's words about the reset are kept to this length. */
const RESET_TEXT_MAX = 160;

/** A reset the provider stated: when (epoch ms), and the shortest phrase of
 * its own that says so. */
export interface StatedReset {
  at: number;
  text: string;
}

/** When the allowance returns (epoch ms), from the phrasings above.
 * Undefined when there is none, or it is in the past or implausibly far. */
export function parseResetAt(text: string, now = Date.now()): number | undefined {
  return parseReset(text, now)?.at;
}

/** parseResetAt, with the provider's own words for it. The first plausible
 * reading wins, in the order below (a precise instant before a duration,
 * before a time of day). */
export function parseReset(text: string, now = Date.now()): StatedReset | undefined {
  if (!text) return undefined;
  for (const read of RESET_READERS) {
    for (const found of read(text, now)) {
      if (Number.isFinite(found.at) && found.at > now && found.at - now <= MAX_RESET_AHEAD_MS) {
        return { at: Math.round(found.at), text: resetPhrase(found.phrase) };
      }
    }
  }
  return undefined;
}

/** Reset fields a provider sends as data rather than words (Gemini's
 * RetryInfo `retryDelay`, Codex's `resets_at`, a `retryAfter`), found in a
 * JSON-RPC error's data or a structured error code, as a phrase parseReset
 * reads. Undefined when there is none. Drivers append it to the message they
 * report, so the reset reaches the failover gate. */
export function resetHintFromData(data: unknown): string | undefined {
  const seen = new Set<unknown>();
  const walk = (value: unknown, depth: number): string | undefined => {
    if (!value || typeof value !== "object" || depth > 4 || seen.has(value)) return undefined;
    seen.add(value);
    const entries = Array.isArray(value) ? value.slice(0, 20).map((item) => [undefined, item] as const) : Object.entries(value).slice(0, 50);
    for (const [key, item] of entries) {
      if (key && RESET_DATA_KEYS.has(key) && (typeof item === "number" || typeof item === "string") && String(item).length <= 40) {
        return `${key}: ${item}`;
      }
    }
    for (const [, item] of entries) {
      const found = walk(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(data, 0);
}

const RESET_DATA_KEYS = new Set(["retryDelay", "retry_delay", "retryAfter", "retry_after", "retry_after_seconds", "resets_in_seconds",
  "resetsInSeconds", "resets_at", "resetsAt", "reset_at", "resetAt"]);

interface ResetReading {
  at: number;
  phrase: string;
}
type ResetReader = (text: string, now: number) => Iterable<ResetReading>;

const UNIT = String.raw`(?:milliseconds?|ms|days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])`;
const DURATION = String.raw`(?:\d+(?:\.\d+)?\s*${UNIT}[\s,]*(?:and\s+)?)+`;
const RESET_WORD = String.raw`\b(?:resets?|try again|retry|available again|renews?|refresh(?:es)?)\b`;

/** A duration ("2 days 4 hours", "4h 12m", "41.5s", "6m0s") in ms. */
function durationMs(text: string): number {
  let total = 0;
  for (const part of text.matchAll(new RegExp(String.raw`(\d+(?:\.\d+)?)\s*(${UNIT})`, "gi"))) {
    const unit = part[2]!.toLowerCase();
    const scale = unit === "ms" || unit.startsWith("milli") ? 1
      : unit[0] === "d" ? DAY_MS : unit[0] === "h" ? HOUR_MS : unit[0] === "m" ? MINUTE_MS : 1_000;
    total += Number(part[1]) * scale;
  }
  return total;
}

/** The reset word just before `index` ("resets at "), when there is one, so
 * the kept phrase reads as the provider wrote it. */
function leadIn(text: string, index: number): number {
  const before = text.slice(Math.max(0, index - 30), index);
  const lead = new RegExp(String.raw`${RESET_WORD}(?:\s+(?:at|on|in))?[\s:=∙·-]*$`, "i").exec(before);
  return lead ? index - (before.length - lead.index) : index;
}

const RESET_READERS: readonly ResetReader[] = [
  // Claude Code's "usage limit reached|1759348800".
  function* epochPipe(text) {
    for (const m of text.matchAll(/(?:usage limit reached\s*)?\|\s*(\d{10})(\d{3})?(?!\d)/gi)) {
      yield { at: Number(m[1]) * 1_000, phrase: m[0] };
    }
  },
  // A structured reset instant: Codex's "resets_at": 1759348800, a
  // "resetsAt", the unified rate-limit header.
  function* epochField(text) {
    for (const m of text.matchAll(/["']?\b(?:resets_at|resetsAt|reset_at|resetAt|ratelimit-unified-reset)["']?\s*[:=]\s*["']?(\d{10}|\d{13})(?!\d)/gi)) {
      yield { at: m[1]!.length === 13 ? Number(m[1]) : Number(m[1]) * 1_000, phrase: m[0] };
    }
  },
  // "2026-09-25T18:00:00Z", "2026-10-03 09:00:00+02:00", "2026-08-08 00:00 UTC".
  function* isoTimestamp(text) {
    for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})\b)?/g)) {
      const [, y, mo, d, h, mi, sec, frac, zoneText] = m;
      const start = leadIn(text, m.index!);
      // A timestamp with no zone counts only after a reset word: on its own
      // it is as likely a log line's.
      if (!zoneText && start === m.index) continue;
      const after = zoneText ? undefined : zoneAfter(text.slice(m.index! + m[0].length));
      const zone = zoneText ? parseZone(zoneText) : after?.zone ?? localZone();
      if (!zone) continue;
      const ms = frac ? Math.round(Number(`0.${frac}`) * 1_000) : 0;
      const at = wallToInstant(Number(y), Number(mo), Number(d), Number(h), Number(mi), zone, Number(sec ?? 0) * 1_000 + ms);
      yield { at, phrase: text.slice(start, m.index! + m[0].length + (after?.length ?? 0)) };
    }
  },
  // "Retry-After: 120", "retry after 3600 seconds".
  function* retryAfter(text, now) {
    for (const m of text.matchAll(new RegExp(String.raw`\bretry[- ]after:?\s*(\d+(?:\.\d+)?)\s*(${UNIT})?`, "gi"))) {
      yield { at: now + (m[2] ? durationMs(`${m[1]}${m[2]}`) : Number(m[1]) * 1_000), phrase: m[0] };
    }
  },
  // Structured durations: Gemini's "retryDelay": "41s", Codex's
  // "resets_in_seconds": 3600, a "retry_after": 30.
  function* durationField(text, now) {
    for (const m of text.matchAll(/["']?\b(retryDelay|retry_delay|retryAfter|retry_after(?:_seconds)?|resets_in_seconds|resetsInSeconds)["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)\s*(ms|s)?(?![a-z\d])/gi)) {
      yield { at: now + Number(m[2]) * (m[3]?.toLowerCase() === "ms" ? 1 : 1_000), phrase: m[0] };
    }
  },
  // "try again in 2 days 4 hours 12 minutes", "resets in 37m", "Please
  // retry in 41.5s", "resets in 2d 4h 30m", Hermes's "resets in ~127h".
  function* relative(text, now) {
    for (const m of text.matchAll(new RegExp(String.raw`${RESET_WORD}\s+in\s+~?\s*(${DURATION})`, "gi"))) {
      const total = durationMs(m[1]!);
      if (total > 0) yield { at: now + total, phrase: m[0] };
    }
  },
  // A time of day, maybe with a date: "resets 3pm (America/New_York)",
  // "resets Oct 3, 9am", "try again tomorrow at 9:00", "resets Thursday
  // 9am", "Access resets at 3:45 PM EDT", "15:05 on 26 Sep 2026".
  function* clock(text, now) {
    for (const m of text.matchAll(new RegExp(RESET_WORD, "gi"))) {
      const start = m.index! + m[0].length;
      const found = readClock(text.slice(start, start + 120), now);
      if (found) yield { at: found.at, phrase: text.slice(m.index!, start + found.length) };
    }
  },
];

const MONTH = String.raw`(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?`;
const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const CLOCK_FILLER = /^(?:[\s∙·•:,\-–—]|\b(?:at|on|by|around|after|the)\b)*/i;
const CLOCK_PARTS = {
  dayWord: /^(today|tonight|tomorrow)\b/i,
  weekday: /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\.?(?![a-z])/i,
  monthDay: new RegExp(String.raw`^${MONTH}\s+(\d{1,2})(?:st|nd|rd|th)?(?![\d:a-z])(?:,?\s*(\d{4})(?![\d:]))?`, "i"),
  dayMonth: new RegExp(String.raw`^(\d{1,2})(?:st|nd|rd|th)?\s+${MONTH}(?![a-z])(?:,?\s*(\d{4})(?![\d:]))?`, "i"),
  meridiem: /^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*([ap])\.?\s*m\b\.?/i,
  hours24: /^(\d{1,2}):(\d{2})(?::\d{2})?(?![\d])/,
  noon: /^(noon|midnight)\b/i,
};

interface ClockReading {
  dayWord?: string;
  weekday?: number;
  date?: { month: number; day: number; year?: number };
  hour?: number;
  minute?: number;
}

/** A time of day (and maybe a date and zone) at the head of `text`, which
 * is what follows a reset word. */
function readClock(text: string, now: number): { at: number; length: number } | undefined {
  const reading: ClockReading = {};
  let i = 0;
  const skipFiller = () => (i += CLOCK_FILLER.exec(text.slice(i))![0].length);
  skipFiller();
  for (let parts = 0; parts < 4; parts++) {
    const rest = text.slice(i);
    let m: RegExpExecArray | null;
    if (!reading.dayWord && reading.weekday === undefined && !reading.date && (m = CLOCK_PARTS.dayWord.exec(rest))) {
      reading.dayWord = m[1]!.toLowerCase();
    } else if (reading.weekday === undefined && !reading.dayWord && (m = CLOCK_PARTS.weekday.exec(rest))) {
      reading.weekday = WEEKDAYS.indexOf(m[1]!.slice(0, 3).toLowerCase());
    } else if (!reading.date && (m = CLOCK_PARTS.monthDay.exec(rest))) {
      reading.date = { month: monthIndex(m[1]!), day: Number(m[2]), ...(m[3] ? { year: Number(m[3]) } : {}) };
    } else if (!reading.date && (m = CLOCK_PARTS.dayMonth.exec(rest))) {
      reading.date = { month: monthIndex(m[2]!), day: Number(m[1]), ...(m[3] ? { year: Number(m[3]) } : {}) };
    } else if (reading.hour === undefined && (m = CLOCK_PARTS.meridiem.exec(rest))) {
      const hour = Number(m[1]);
      if (hour < 1 || hour > 12) return undefined;
      reading.hour = (hour % 12) + (m[3]!.toLowerCase() === "p" ? 12 : 0);
      reading.minute = m[2] ? Number(m[2]) : 0;
    } else if (reading.hour === undefined && (m = CLOCK_PARTS.hours24.exec(rest))) {
      reading.hour = Number(m[1]);
      reading.minute = Number(m[2]);
    } else if (reading.hour === undefined && (m = CLOCK_PARTS.noon.exec(rest))) {
      reading.hour = m[1]!.toLowerCase() === "noon" ? 12 : 0;
      reading.minute = 0;
    } else break;
    i += m[0].length;
    const before = i;
    skipFiller();
    // Filler only counts when something follows it.
    if (!Object.values(CLOCK_PARTS).some((part) => part.test(text.slice(i)))) i = before;
  }
  if (reading.hour === undefined || reading.hour > 23 || reading.minute! > 59) return undefined;
  if (reading.date && (reading.date.month < 1 || reading.date.day < 1 || reading.date.day > 31)) return undefined;
  const after = zoneAfter(text.slice(i));
  const zone = after?.zone ?? localZone();
  const length = i + (after?.length ?? 0);
  const today = zonedToday(now, zone);
  const at = (year: number, month: number, day: number) => wallToInstant(year, month, day, reading.hour!, reading.minute!, zone);
  if (reading.date) {
    let found = at(reading.date.year ?? today.year, reading.date.month, reading.date.day);
    // "Jan 2" read on Dec 30 is next year's.
    if (reading.date.year === undefined && found <= now - DAY_MS) found = at(today.year + 1, reading.date.month, reading.date.day);
    return { at: found, length };
  }
  if (reading.weekday !== undefined) {
    const ahead = (reading.weekday - today.weekday + 7) % 7;
    let found = at(today.year, today.month, today.day + ahead);
    if (found <= now) found = at(today.year, today.month, today.day + ahead + 7);
    return { at: found, length };
  }
  if (reading.dayWord === "tomorrow") return { at: at(today.year, today.month, today.day + 1), length };
  // A bare time of day (or "today") that has already passed means tomorrow.
  let found = at(today.year, today.month, today.day);
  if (found <= now) found = at(today.year, today.month, today.day + 1);
  return { at: found, length };
}

const monthIndex = (name: string) =>
  ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(name.slice(0, 3).toLowerCase()) + 1;

// ── zones ────────────────────────────────────────────────────────────────

/** A named zone (IANA), or a fixed offset from UTC in minutes. */
type Zone = { name: string } | { offsetMinutes: number };

/** Common abbreviations the harnesses print (Gemini's "3:45 PM EDT").
 * Ambiguous ones (IST, CST in Asia) are left out: the local zone applies. */
const ZONE_ABBREVIATIONS: Record<string, number> = {
  UTC: 0, GMT: 0, Z: 0, WET: 0, BST: 60, CET: 60, CEST: 120, EET: 120, EEST: 180, MSK: 180,
  EST: -300, EDT: -240, CST: -360, CDT: -300, MST: -420, MDT: -360, PST: -480, PDT: -420, AKST: -540, AKDT: -480, HST: -600,
  JST: 540, KST: 540, AEST: 600, AEDT: 660, NZST: 720, NZDT: 780,
};
const ZONE_TOKEN = String.raw`[A-Za-z]+\/[A-Za-z0-9_+\-]+(?:\/[A-Za-z0-9_+\-]+)?|(?:UTC|GMT)\s*[+-]\s*\d{1,2}(?::?\d{2})?|[+-]\d{2}:?\d{2}|[A-Z]{1,5}`;

function parseZone(token: string): Zone | undefined {
  const text = token.trim();
  const offset = /^(?:UTC|GMT)?\s*([+-])\s*(\d{1,2})(?::?(\d{2}))?$/i.exec(text);
  if (offset) {
    const minutes = Number(offset[2]) * 60 + Number(offset[3] ?? 0);
    return minutes <= 14 * 60 ? { offsetMinutes: offset[1] === "-" ? -minutes : minutes } : undefined;
  }
  const upper = text.toUpperCase();
  if (upper in ZONE_ABBREVIATIONS) return { offsetMinutes: ZONE_ABBREVIATIONS[upper]! };
  return text.includes("/") && validTimeZone(text) ? { name: text } : undefined;
}

/** The zone named right after a time: "(America/New_York)", "(UTC)", " EDT",
 * " GMT+2", " +02:00", " UTC-5", or a parenthesis a few words on ("3pm
 * tomorrow (Europe/Berlin)", "at 3pm (your time, America/New_York)"). */
function zoneAfter(text: string): { zone: Zone; length: number } | undefined {
  const bare = new RegExp(String.raw`^\s*,?\s*(${ZONE_TOKEN})(?![A-Za-z0-9/])`).exec(text);
  const bareZone = bare ? parseZone(bare[1]!) : undefined;
  if (bare && bareZone) return { zone: bareZone, length: bare[0].length };
  const paren = /^[^()\n]{0,20}\(([^()\n]{1,60})\)/.exec(text);
  if (paren) {
    for (const token of paren[1]!.split(/[\s,;]+/).reverse()) {
      const zone = parseZone(token);
      if (zone) return { zone, length: paren[0].length };
    }
    // "(GMT+2)" with a space inside, "(UTC - 5)".
    const whole = parseZone(paren[1]!);
    if (whole) return { zone: whole, length: paren[0].length };
  }
  return undefined;
}

function validTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const localZone = (): Zone => ({ name: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC" });

function zonedParts(at: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(new Date(at));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return { year: value("year"), month: value("month"), day: value("day"), hour: value("hour") % 24, minute: value("minute"), second: value("second") };
}

/** Today's date (and weekday, 0 = Sunday) in `zone`. */
function zonedToday(now: number, zone: Zone) {
  const { year, month, day } = "name" in zone ? zonedParts(now, zone.name) : (() => {
    const shifted = new Date(now + zone.offsetMinutes * MINUTE_MS);
    return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
  })();
  return { year, month, day, weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay() };
}

/** The instant a wall-clock time in `zone` names (Date.UTC normalizes a day
 * past the month's end). */
function wallToInstant(year: number, month: number, day: number, hour: number, minute: number, zone: Zone, extraMs = 0): number {
  const wall = Date.UTC(year, month - 1, day, hour, minute) + extraMs;
  if (!("name" in zone)) return wall - zone.offsetMinutes * MINUTE_MS;
  const offsetAt = (at: number) => {
    const p = zonedParts(at, zone.name);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1_000) * 1_000;
  };
  let at = wall - offsetAt(wall);
  at = wall - offsetAt(at);
  return at;
}

/** The kept phrase: one line, trimmed of trailing punctuation, bounded. */
function resetPhrase(text: string): string {
  const phrase = text.replace(/\s+/g, " ").trim().replace(/^[\s|,;:∙·-]+|[\s,;:.∙·-]+$/g, "");
  return phrase.length > RESET_TEXT_MAX ? `${phrase.slice(0, RESET_TEXT_MAX - 1)}…` : phrase;
}
