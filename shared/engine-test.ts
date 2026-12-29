// The answer to a person's Test on an account row
// (POST /api/engines/:instanceId/test, server/routes/engine-test.ts): one
// tiny real turn on that engine, so a pass means turns will work.
import type { EngineFailoverReason } from "./engine-tiers.ts";

/** Who the engine is signed in as, as the engine itself reports it: display
 * fields only, never a credential. */
export interface EngineAccountIdentity {
  email?: string;
  organization?: string;
  method?: "login" | "api-key";
}

/** `provider`: the engine answered with a failure. `timeout`: it said
 * nothing in time. `signed-out` and `unavailable`: no turn was sent. */
export type EngineTestCause = "provider" | "timeout" | "signed-out" | "unavailable";

export interface EngineTestResponse {
  ok: boolean;
  /** A passing test ended a rest this engine was in. */
  restCleared?: boolean;
  cause?: EngineTestCause;
  /** The failure in the words Settings already uses for a rest. */
  failure?: EngineFailoverReason;
  /** The provider's own words, secrets masked. */
  message?: string;
  account?: EngineAccountIdentity;
}

/** The one line a row shows for who is signed in: the email, else the team
 * or organisation, else nothing. */
export const accountIdentityLabel = (account: EngineAccountIdentity | undefined): string | undefined =>
  account?.email?.trim() || account?.organization?.trim() || undefined;
