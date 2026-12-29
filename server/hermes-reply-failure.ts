// Hermes Agent's terminal copy once its retries and own fallbacks are spent
// (agent/turn_failure_copy.py), sent as the turn's only reply with a normal
// end_turn. It leads with the provider's label, so it cannot be held by head;
// it arrives as one chunk (2026-10-17: "ChatGPT or Codex Subscription
// rate-limited every one of 3 attempts — its usage limit resets in ~127h.
// ... add a backup provider with `hermes fallback add`."). Anchored to the
// whole lead sentence, and to the /retry or /model next step it always gives.
import { classifyEngineFailure, isCredentialDead, REPLY_FAILURE_MAX_CHARS, type EngineFailure } from "./engine-failure.ts";

const LABEL = "[^\\n]{1,80}?";
const EXHAUSTED = new RegExp(`^${LABEL} (?:rate-limited every one of \\d+ attempts|reported it was overloaded on all \\d+ attempts|returned a server error on all \\d+ attempts|didn[’']t respond in time on any of \\d+ attempts|didn[’']t answer after \\d+ attempts|sent back an empty or broken reply \\d+ times)\\b[\\s\\S]*(?:/retry|/model)`, "i");
const MODEL_MISSING = /^Model '[^'\n]{1,200}' isn[’']t available on [^\n]{1,80}\. Pick a different model with \/model\b/i;
const REJECTED = new RegExp(`^${LABEL} rejected the request and retrying won[’']t help\\.`, "i");
const AUTH = new RegExp(`^${LABEL} rejected your (?:sign-in|API key), so the model can[’']t be reached\\.`, "i");

/** The failure a whole Hermes reply reports, or null for anything else even after earlier progress or tool calls. */
export function hermesReplyFailure(text: string, now = Date.now()): EngineFailure | null {
  const reply = text.trim();
  if (!reply || reply.length > REPLY_FAILURE_MAX_CHARS) return null;
  if (AUTH.test(reply)) return { kind: "auth_failed", ...(isCredentialDead(reply) ? { permanent: true } : {}) };
  if (!EXHAUSTED.test(reply) && !MODEL_MISSING.test(reply) && !REJECTED.test(reply)) return null;
  // "Provider said: HTTP 429: The usage limit has been reached" is a usage
  // limit with its reset; a server error or a missing model is not.
  const failure = classifyEngineFailure(reply, now);
  return failure && failure.kind !== "auth_failed" ? failure : { kind: "provider_error" };
}
