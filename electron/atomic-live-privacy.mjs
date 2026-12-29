// Pure window-title privacy check for Atomic Live's main-process controller.
// Mirrors server/atomic-live/privacy-guard.ts without crossing the .mjs/.ts
// boundary. Inspired by Hover (github.com/promptadvisers/hover, MIT License;
// see NOTICE). Original Atomic code.

const INCOGNITO_PATTERN =
  /\b(?:private\s+browsing|inprivate|incognito|private\s+window|private\s+session|tor\s+browser)\b/i;

function normalize(text) {
  return String(text ?? "")
    .slice(0, 512)
    .normalize("NFKC")
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .replace(/[_\-\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Inspect visible window titles for private/incognito browser windows
 * (blocked by default). Password-manager windows do not shield Atomic Live:
 * Erick keeps a vault open while working, so a vault must never pause Live.
 * @param {readonly string[]} titles
 * @param {{ incognitoShield?: boolean }} [options]
 * @returns {{ kind: "incognito", reason: string } | null}
 */
export function classifyProtectedWindows(titles, options = {}) {
  const incognitoShield = options.incognitoShield !== false;
  for (const raw of titles) {
    const clean = normalize(raw);
    if (!clean) continue;
    if (incognitoShield && INCOGNITO_PATTERN.test(clean)) {
      return {
        kind: "incognito",
        reason: "Incognito Shield paused Atomic Live while a private browser window is active.",
      };
    }
  }
  return null;
}
