// When a provider's 401/403 means "signed out" and when it means "this
// model is not open to you" (server/engine-failure.ts reads both).
//
// Written 2026-11-10 while chasing "Claude needs sign-in" on a Mac whose
// Claude subscription was active. That stop turned out to be a real expired
// login (the borrowed Anthropic profile token; see isolateAnthropicProfile in
// server/drivers/claude-auth-status.ts), not a misread. What stays here is the
// guard the search showed was missing: the sign-in patterns matched a bare
// 401 or 403 anywhere in the text, and a model the signed-in plan does not
// open is not fixed by a new sign-in, so it must not rest the whole account.

/** A 401 or 403 that is a failed sign-in: written as a status ("API Error:
 * 401", "HTTP 403", "status 401") or beside sign-in words, never a bare
 * number in a usage, plan or new-model message. */
export const AUTH_STATUS: readonly RegExp[] = [
  // "API Error: 401", "HTTP 403", "HTTP/1.1 403", "status code 401", "error
  // code: 403", JSON "status":401. A bare "code" is not enough ("exited with
  // code 403" is a process), and neither is a count ("Error 403 files").
  /\b(?:api error|http(?:\/\d(?:\.\d)?)?|(?:status|error|response)(?:[ _]?code)?)\b["\s:=([]*40[13]\b(?!\s+(?:of|files?|rows?|items?|messages?|tokens?|results?|lines?|bytes|tests?|errors?|warnings?|seconds?|minutes?|ms|times)\b)|"code"\s*:\s*40[13]\b/i,
  // OpenCode's ACP shape, "Upstream request failed: [401] ...". The bracket
  // alone is not a status: "[403] indexing files" is a log line.
  /\b(?:failed|error|rejected)\b[^\n[]{0,12}\[40[13]\]/i,
  // "Request failed with 401", "Request failed (403)": the number ends the
  // thought.
  /\b(?:failed|rejected|responded|answered)(?: with)?(?: (?:a|an|status|http|code))* \(?40[13]\)?(?=\s*(?:$|[.,;:)\]]|from\b|error\b|response\b))/i,
  // "received 403 from upstream". These verbs also count things ("returned
  // 401."), so the number needs what it came from.
  /\b(?:returned|received|got) (?:a |an )?\(?40[13]\)?(?=\s*(?:from\b|error\b|response\b))/i,
  /\b40[13]\b[^\n]{0,160}\b(?:unauthori[sz]ed|unauthenticated|authenticat\w*|api[ _-]?key|oauth|(?:access |bearer )?token|credentials?|log(?:ged)?[ -]?in|sign(?:ed)?[ -]?in)\b/i,
];

// The shapes read. The second is Claude Code's own wording; the first is the
// Anthropic API's permission_error shape and was not captured from a live
// failure:
//   "API Error: 403 {"type":"error","error":{"type":"permission_error",
//    "message":"Your plan does not include access to claude-fable-5-2."}}"
//   "There's an issue with the selected model (claude-fable-5-2). It may not
//    exist or you may not have access to it. Run /model to pick a different
//    model."
// Every pattern needs the word "model" or a model's own name. A product name
// alone does not count: "Your account does not have access to Claude. Please
// login again" is the wrong account signed in, which is a sign-in.
const MODEL_NAME = "model|claude-[\\w.-]+|gpt-[\\w.-]+|gemini-[\\w.-]+|grok-[\\w.-]+|opus|sonnet|haiku|fable";
const MODEL_ACCESS_REFUSED: readonly RegExp[] = [
  /\bissue with the selected model\b|\bmodel\b[^\n]{0,120}\b(?:may|does) not exist or you (?:may |do )?not have access\b/i,
  /\b(?:do(?:es)?n['’]?t|do(?:es)? not) (?:currently )?have access to (?:the |this |that )?(?:model\b|claude-|gpt-|gemini-|grok-|o\d)/i,
  new RegExp(`\\b(?:plan|subscription|organi[sz]ation|account|tier) (?:does not|doesn['’]?t) (?:include|support|allow|have access to)\\b[^.\\n]{0,80}\\b(?:${MODEL_NAME})\\b`, "i"),
  /\b(?:model|claude-[\w.-]+|opus|sonnet|haiku|fable)\b(?:[^.\n]|\.\d){0,80}\b(?:is |are )?(?:not available|unavailable|not included|not enabled|not supported) (?:on|in|for|with) (?:your|this|the) (?:current )?(?:plan|subscription|account|organi[sz]ation|tier|authentication method|auth method)\b/i,
  /\bmodel_not_found\b|\bnot_found_error\b[^\n]{0,200}\bmodel\b|\bmodel\b[^\n]{0,40}\bnot_found_error\b/i,
  new RegExp(`\\bpermission_error\\b[^\\n]{0,240}\\b(?:${MODEL_NAME})\\b`, "i"),
];

// Real sign-in or dead-credential words win, whatever model the message
// names: "OAuth token expired", "token has been revoked", "login again",
// "OAuth token does not meet scope requirement".
const SIGN_IN_WORDS = /\bnot (?:logged|signed) in\b|\b(?:please )?run \/login\b|\blog ?in again\b|\bsign ?in again\b|\bre-?authenticat\w*|\b(?:login|sign-?in|token|session|credentials?) (?:has |have )?expired\b|\b(?:token|key|credentials?|session) (?:has |have |was |were )?(?:been )?revoked\b|\bauthentication_error\b|\boauth\b|\bscope requirement\b|\binvalid[ _-]?(?:x-)?api[ _-]?key\b|\bkey (?:has |was )?(?:been )?(?:expired|revoked)\b/i;

/** Whether the text says the signed-in account may not use this model (a
 * plan, organization or model-id refusal). That model rests
 * (request_rejected, scoped to it); the login and the engine's other models
 * stay good. */
export function isModelAccessRefused(text: string): boolean {
  if (!text || SIGN_IN_WORDS.test(text)) return false;
  return MODEL_ACCESS_REFUSED.some((pattern) => pattern.test(text));
}
