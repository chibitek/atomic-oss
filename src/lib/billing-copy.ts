// The line under each AI provider in Settings that says how it is paid for.
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { accountProvider, planTerms, type Billing, type PlanTerms } from "../../shared/provider-accounts";

/** What each plan that uses a key is, and where its key comes from. */
const PLAN_NOTES: Readonly<Record<string, LocaleKey>> = {
  qwenCodingPlan: "billing.plan.qwenCodingPlan",
  minimaxPlan: "billing.plan.minimaxPlan",
  ollamaCloud: "billing.plan.ollamaCloud",
  opencodeGo: "billing.plan.opencodeGo",
  nous: "billing.plan.nous",
};

/** The plan's terms in a few words, when they are more than "subscription"
 * or "per use": an included monthly credit says whether unused credit is
 * lost and what happens after it. */
export function termsLabel(terms: PlanTerms): string | undefined {
  if (terms.kind !== "includedCredit") return undefined;
  const after = t(terms.afterCredit === "overage" ? "billing.terms.overage" : "billing.terms.stops");
  const unused = t(terms.unusedCredit === "expires" ? "billing.terms.expires" : "billing.terms.rollsOver");
  return terms.monthlyCreditUsd !== undefined
    ? t("billing.terms.includedCreditAmount", { amount: `$${terms.monthlyCreditUsd.toLocaleString("en-US")}`, unused, after })
    : t("billing.terms.includedCredit", { unused, after });
}

export function billingLabel(billing: Billing, kind: "apiKey" | "signIn", providerId?: string): string {
  const provider = providerId ? accountProvider(providerId) : undefined;
  const terms = provider && billing === "subscription" ? termsLabel(planTerms(provider)) : undefined;
  if (terms) return terms;
  if (billing === "payPerUse") return t("billing.payPerUse");
  if (billing === "free") return t(provider?.kind === "apiKey" && provider.keyless ? "billing.freeKeyless" : "billing.free");
  return t(kind === "signIn" ? "billing.subscriptionSignIn" : "billing.subscriptionPlanKey");
}

export function planNote(providerId: string): string | undefined {
  return Object.hasOwn(PLAN_NOTES, providerId) ? t(PLAN_NOTES[providerId]) : undefined;
}
