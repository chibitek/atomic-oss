// Failures only the person can end (docs/chibitek/engine-tiers.md, "Automatic
// failover"). Most failures pass: an allowance resets, a sign-in is renewed,
// an outage clears, and the engine's rest is sized for that. These do not.
// Whatever Atomic waits, the engine fails the same way until the person
// replaces a key, changes a plan or picks another model, so a short rest only
// sends more turns into it: each one waits on an engine Atomic already knows
// is broken before it moves on.
//
//   dead-credential      the key itself expired or was revoked, or a key
//                        account's access token is dead; signing in again
//                        does not renew it (`auth_failed`)
//   plan-without-access  the plan or subscription does not include the
//                        product at all (`provider_error`)
//   retired-model        the provider retired the model (`provider_error`)
//
// isPermanentFailure is the one place that decides it. The failover gate asks
// it for every failed turn, however the failure was read (a pattern, a
// driver's tag, a stop reason, or nothing recognised). A permanent failure
// takes the long rest with silent probes (server/engine-rest.ts), so the
// engine is back by itself once it works again and no turn is sent to it
// meanwhile. Whose rest it is (the account, one provider, one model) is
// failureRest's (server/injected-model-rest.ts).
//
// Pure, and narrow on purpose: a pattern here benches an engine for days, so
// each one reads what the provider meant and nothing that a retry, a wait or
// a new sign-in would fix. The real messages are in the test file.
import { isModelAccessRefused } from "./model-access-refusal.ts";

// A credential that is dead for good: the key expired, was revoked or
// disabled. OpenCode Zen, 2026-10-19, as a JSON-RPC internal error:
//   "Internal error: This API key has expired. Create a new API key in
//    OpenCode Console and replace it in your client or secret store.
//    Signing in again will not renew this key."
export const CREDENTIAL_DEAD: readonly RegExp[] = [
  /\b(?:api[ _-]?)?key (?:has |is |was )?(?:been )?(?:expired|revoked|disabled|deactivated|deleted)\b/i,
  /\b(?:expired|revoked|disabled|deactivated|deleted) (?:api[ _-]?)?key\b/i,
  /\b(?:api_key_expired|key_expired|expired_api_key|revoked_api_key|api_key_revoked)\b/i,
  /\bsigning in again will not renew\b/i, /^Internal error: User not found\.? \(session\/prompt\b/, // OpenRouter's dead key, via OpenCode
  // A key account's access token, refused with a 401: the provider calls the
  // credential an API key (`invalid_api_key`) and says the token is invalid or
  // expired. All three, so a lapsed OAuth login ("401 ... OAuth token has
  // expired", which a sign-in renews) and a mistyped key are not this. Qwen on
  // an OpenAI-compatible account, 2026-12-23, 59 half-hour rests in a row:
  //   upstream HTTP 401: {"error":{"code":"invalid_api_key","message":"invalid access token or token expired",...}}
  /^(?=[\s\S]*\b401\b)(?=[\s\S]*\binvalid_api_key\b)[\s\S]*\b(?:(?:invalid|expired) (?:access )?token|(?:access )?token (?:is |has )?(?:invalid|expired))\b/i,
];

/** Whether the text says the credential itself is dead (expired or revoked
 * key), which no retry or fresh sign-in fixes. */
export function isCredentialDead(text: string): boolean {
  return Boolean(text) && CREDENTIAL_DEAD.some((pattern) => pattern.test(text));
}

// The plan the account is on does not include the product. The plan is the
// subject and access is what it lacks: "the agent does not have access to
// that file" is a tool's trouble. Kimi, 2026-12-23, six one-minute rests:
//   Kimi: 403 Your current subscription does not have access to Kimi Code right now. Upgrade your plan to keep cod...
const PLAN_WITHOUT_ACCESS = /\b(?:subscription|plan|account|tier|organi[sz]ation) (?:does not|doesn['’]?t|do not|don['’]?t) (?:currently )?(?:have|include|grant|allow) access\b/i;
// Words that say a new sign-in is the fix ("... does not have access to
// Claude. Please login again" is the wrong account signed in).
const SIGN_IN_FIXES = /\blog ?in\b|\bsign ?in\b|\bre-?authenticat\w*/i;

// The provider retired the model: it is gone, not going. A notice that it
// will be retired later is a warning on a turn that may have failed for
// another reason. An OpenAI-compatible account, 2026-12-23, five rests:
//   upstream HTTP 404: {"status":404,"message":"This model has been retired. Please select a different model to continue!"}
const MODEL_RETIRED = /\bmodel\b(?:[^.\n]|\.\d){0,80}\b(?:(?:has been|was|is) (?:retired|decommissioned|discontinued|shut ?down)|(?:has been|was) deprecated|(?:is |are )?no longer (?:available|supported|offered|served))\b/i;
const RETIRES_LATER = /\bwill (?:be |no longer be )(?:retired|deprecated|decommissioned|discontinued|removed|shut ?down|available|supported)\b/i;

/** Why a failure lasts until the person acts. */
export type PermanentCause = "dead-credential" | "plan-without-access" | "retired-model";

/** Why a failure of this kind, in the engine's own words, will not pass by
 * itself; undefined when it may. The kind comes first: a usage limit or a
 * stall is never permanent, whatever else its message says. */
export function permanentCause(kind: string, text: string): PermanentCause | undefined {
  if (!text) return undefined;
  if (kind === "auth_failed") return isCredentialDead(text) ? "dead-credential" : undefined;
  // A model the plan does not open rests alone and briefly, as it always has.
  if (kind !== "provider_error" || isModelAccessRefused(text)) return undefined;
  if (MODEL_RETIRED.test(text) && !RETIRES_LATER.test(text)) return "retired-model";
  return PLAN_WITHOUT_ACCESS.test(text) && !SIGN_IN_FIXES.test(text) ? "plan-without-access" : undefined;
}

/** Whether only the person can end this failure. The one owner of that
 * question: nothing else decides it. */
export const isPermanentFailure = (kind: string, text: string): boolean => permanentCause(kind, text) !== undefined;
