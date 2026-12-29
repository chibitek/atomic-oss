// What a Test on an account row says (src/components/AccountTest.tsx). A
// failure is named in the words Settings already uses for a resting engine
// (engineTiers.rest.reason.*), followed by the provider's own, so "Out of
// tokens" means the same thing on every screen.
import { accountIdentityLabel, type EngineTestResponse } from "../../shared/engine-test";
import type { LocaleKey } from "@/locales";
import { t } from "./i18n";

export interface EngineTestVerdict {
  ok: boolean;
  text: string;
}

function reason(result: EngineTestResponse): string {
  if (result.cause === "signed-out") return t("engineTest.signedOut");
  if (result.cause === "unavailable") return result.message || t("engineTest.unavailable");
  const kind = result.cause === "timeout" ? "stalled" : result.failure ?? "provider_error";
  return t(`engineTiers.rest.reason.${kind}` as LocaleKey);
}

/** `shown`: the identity the row already displays, which is not repeated. A
 * test that finds a different account than the row shows still names it. */
export function engineTestVerdict(result: EngineTestResponse, shown?: string): EngineTestVerdict {
  const identity = accountIdentityLabel(result.account);
  const signedInAs = identity && identity !== shown ? t("engineTest.signedInAs", { account: identity }) : undefined;
  if (result.ok) {
    return { ok: true, text: [t("engineTest.passed"), result.restCleared ? t("engineTest.restEnded") : undefined, signedInAs].filter(Boolean).join(" ") };
  }
  const said = result.cause === "provider" && result.message ? t("engineTiers.rest.historySaid", { text: result.message }) : undefined;
  return { ok: false, text: [t("engineTest.failed", { reason: reason(result) }), said, signedInAs].filter(Boolean).join(" · ") };
}
