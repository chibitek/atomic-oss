// The name of each setup step, shared by the wizard, the Settings checklist
// and the "You're all set" summary.
import { t } from "@/lib/i18n";
import type { Screen } from "@/lib/setup-wizard";
import type { LocaleKey } from "@/locales";

export function stepLabel(screen: Screen): string {
  if (screen.step === "connect" && screen.plan) {
    return t("setup.step.connectPlan", { plan: t(`setup.plan.${screen.plan}.name` as LocaleKey) });
  }
  return t(`setup.step.${screen.step}` as LocaleKey);
}
