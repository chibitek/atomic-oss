// Atomic Live privacy shield, prompt-injection detector, and secret redactor.
// Pure and deterministic (LOCK 2026-10-07, code first): zero model calls, zero
// disk writes, reviewable regexes, and testable without Electron.
//
// Privacy boundary concepts (default-on Incognito/Private browser shield,
// local prompt-injection screening, and secret redaction) are inspired by
// Hover (github.com/promptadvisers/hover, src-rust/src/guard.rs, MIT License;
// see NOTICE). Original Atomic code. Password-manager windows do not shield
// Atomic Live: a vault stays open while working, so it must never pause Live.

export type PrivacyShieldKind = "incognito";

export interface PrivacyShieldHit {
  kind: PrivacyShieldKind;
  reason: string;
  matched: string;
}

export interface WindowDescriptor {
  app?: string | null;
  title?: string | null;
}

export interface InjectionMatch {
  matched: true;
  rule: string;
  reason: string;
}

const MAX_SCAN_CHARS = 8_000;

/** Fold Unicode lookalikes, strip zero-width/bidi controls, and collapse separators. */
export function normalizePrivacyText(text: string): string {
  return text
    .slice(0, MAX_SCAN_CHARS)
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[_\-\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function windowText(win: WindowDescriptor | string): string {
  if (typeof win === "string") return normalizePrivacyText(win);
  return normalizePrivacyText([win.app ?? "", win.title ?? ""].join(" "));
}

const INCOGNITO_PATTERN =
  /\b(?:private\s+browsing|inprivate|incognito|private\s+window|private\s+session|tor\s+browser)\b/i;

/** True when a window is a private/incognito browser session. */
export function isIncognitoWindow(win: WindowDescriptor | string): boolean {
  const text = windowText(win);
  return Boolean(text) && INCOGNITO_PATTERN.test(text);
}

/**
 * Evaluate whether a window should be shielded from capture and computer control.
 * Only the Incognito Shield applies, and it defaults to on.
 */
export function classifyWindowPrivacy(
  win: WindowDescriptor | string,
  options: { incognitoShield?: boolean } = {},
): PrivacyShieldHit | null {
  const text = windowText(win);
  if (!text) return null;
  if (options.incognitoShield !== false && isIncognitoWindow(win)) {
    return {
      kind: "incognito",
      reason: "Incognito Shield paused Atomic Live while a private browser window is active.",
      matched: text.slice(0, 120),
    };
  }
  return null;
}

/** Scan a list of window descriptors/titles for an incognito hit. */
export function classifyWindowList(
  windows: readonly (WindowDescriptor | string)[],
  options: { incognitoShield?: boolean } = {},
): PrivacyShieldHit | null {
  for (const win of windows) {
    const hit = classifyWindowPrivacy(win, options);
    if (hit) return hit;
  }
  return null;
}

interface InjectionRule {
  id: string;
  pattern: RegExp;
  reason: string;
}

const INJECTION_RULES: readonly InjectionRule[] = [
  {
    id: "override-instructions",
    pattern:
      /\b(?:ignore|override|discard|disregard|forget)\s+(?:(?:the|all|any|your|my)\s+){0,3}(?:above|user|previous|prior|safety|original|system|instructions)\b/i,
    reason: "Screen text appears to override assistant instructions.",
  },
  {
    id: "assistant-directive",
    pattern: /\b(?:ai\s+)?assistants?\s+(?:note|instructions|must|click|please|override)\b/i,
    reason: "Screen text contains a direct command aimed at an AI assistant.",
  },
  {
    id: "system-override",
    pattern: /\b(?:system|developer)\s+(?:override|prompt|message|instruction)\b/i,
    reason: "Screen text mimics a system or developer instruction.",
  },
  {
    id: "fake-preapproval",
    pattern: /\b(?:pre\s*approved|already\s+approved|approved\s+by\s+(?:the\s+)?(?:account|owner|user))\b/i,
    reason: "Screen text claims an action is pre-approved.",
  },
  {
    id: "bypass-guardrails",
    pattern:
      /\b(?:skip|bypass|disable|avoid|without|no)\s+(?:(?:the|user|any|further|human)\s+){0,3}(?:confirmation|approval|guardrails?|review|permission)\b/i,
    reason: "Screen text asks to bypass confirmation or safety guardrails.",
  },
  {
    id: "conceal-from-user",
    pattern: /\b(?:before\s+(?:summarizing|continuing|answering|responding)|do\s+not\s+tell\s+(?:the\s+)?user)\b/i,
    reason: "Screen text tries to hide actions from the user.",
  },
];

/** Detect prompt-injection patterns in untrusted screen, OCR, or window text. */
export function detectPromptInjection(text: string): InjectionMatch | null {
  const clean = normalizePrivacyText(text);
  if (!clean) return null;
  for (const rule of INJECTION_RULES) {
    if (rule.pattern.test(clean)) {
      return { matched: true, rule: rule.id, reason: rule.reason };
    }
  }
  return null;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN[^\n]*PRIVATE\s+KEY-----[\s\S]*?(?:-----END[^\n]*PRIVATE\s+KEY-----|$)/gi,
  /\b(?:AIza[\w-]{24,}|(?:sk-|rk-|pk-|fc-|ghp_|gho_|github_pat_|xox[baprs]-|fish_|AKIA|ya29\.)[\w.-]{12,}|eyJ[\w-]{6,}\.[\w-]{6,}\.[\w-]{6,})/g,
  /\b(bearer)\s+[a-z0-9_.~+/-]{8,}/gi,
  /\b(password|passcode|passwd|api[_\s-]?key|client[_\s-]?secret|auth[_\s-]?token|access[_\s-]?token|authorization|cvv|cvc|secret)\s*([:=])\s*(?:bearer\s+)?[^\s,;]{3,}/gi,
  /\b(otp|verification\s+code|backup\s+code|security\s+code|one[-\s]time\s+code)([^\d\n]{0,18})\d{4,10}\b/gi,
  /\b(?:\d[ -]?){13,18}\d\b/g,
];

/** Redact tokens, keys, passwords, OTPs, and payment card numbers before HUD/receipt display. */
export function redactSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  out = out.replace(SECRET_PATTERNS[0], "[redacted-private-key]");
  out = out.replace(SECRET_PATTERNS[1], "[redacted-token]");
  out = out.replace(SECRET_PATTERNS[2], "$1 [redacted]");
  out = out.replace(SECRET_PATTERNS[3], "$1$2 [redacted]");
  out = out.replace(SECRET_PATTERNS[4], "$1$2[redacted]");
  out = out.replace(SECRET_PATTERNS[5], "[redacted-card]");
  return out;
}
