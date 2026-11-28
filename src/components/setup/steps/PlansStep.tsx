// Step 2: which AI plans the person already has. A picture card for each,
// pick all that apply. "I have an API key" opens the API keys step; "I'm not
// sure" leads to a recommendation instead of a connect screen. One sentence
// explains subscription versus pay-per-use, and the recommended setup
// updates as cards are picked.
import type { ReactNode } from "react";
import { Check, HelpCircle, KeyRound } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { CHIBITEK_PLAN_ORDER, PLAN_IDS, recommendation, type PlanId } from "@/lib/setup-wizard";
import type { LocaleKey } from "@/locales";
import { ProviderMark } from "../../ProviderIcons";
import { SUPPORT_EMAIL, WhatIsThis } from "../parts";

const PLAN_MARK: Partial<Record<PlanId, string>> = {
  claude: "claudeAgent",
  chatgpt: "codex",
  gemini: "antigravityAgent",
  grok: "grokAgent",
  cursor: "cursorAgent",
  museCode: "museCode",
  ollama: "ollamaCloud",
  kimi: "kimiAgent",
  qwen: "qwenAgent",
  opencodeGo: "opencodeGo",
};

export function planName(plan: PlanId, chibitek?: boolean): string {
  if (chibitek && CHIBITEK_PLANS.includes(plan)) return t(`setup.plan.${plan}.chibitekName` as LocaleKey);
  return t(`setup.plan.${plan}.name` as LocaleKey);
}

/** The company plans Chibitek staff have, shown first for them: each signs in
 * with the person's own Chibitek seat. */
export const CHIBITEK_PLANS: readonly PlanId[] = CHIBITEK_PLAN_ORDER;

function planMark(plan: PlanId): ReactNode {
  const driver = PLAN_MARK[plan];
  if (driver) return <ProviderMark driverKind={driver} size={26} />;
  if (plan === "apiKey") return <KeyRound size={24} className="text-ink-secondary" aria-hidden="true" />;
  return <HelpCircle size={24} className="text-ink-secondary" aria-hidden="true" />;
}

export function PlansStep({ picks, chibitek, onToggle }: { picks: readonly PlanId[]; chibitek: boolean | undefined; onToggle: (plan: PlanId) => void }) {
  const advice = recommendation(picks, chibitek);
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.plans.intro")}</p>
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.plans.billing")}</p>
      {chibitek ? (
        <>
          <h2 className="mt-4 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.plans.chibitekTitle")}</h2>
          <PlanGrid plans={CHIBITEK_PLANS} picks={picks} chibitek onToggle={onToggle} label={t("setup.plans.chibitekTitle")} />
          <p className="mt-2 text-[12.5px] leading-relaxed text-ink-secondary">
            {t("setup.plans.chibitekNotSure", { email: SUPPORT_EMAIL })}
          </p>
          <h2 className="mt-5 text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.plans.otherTitle")}</h2>
          <PlanGrid plans={PLAN_IDS.filter((plan) => !CHIBITEK_PLANS.includes(plan))} picks={picks} onToggle={onToggle} label={t("setup.plans.otherTitle")} />
        </>
      ) : (
        <PlanGrid plans={PLAN_IDS} picks={picks} onToggle={onToggle} label={t("setup.plans.groupLabel")} />
      )}
      <div className="mt-4 rounded-xl border border-hairline/40 bg-card px-3.5 py-3" aria-live="polite">
        <div className="text-[11.5px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.plans.recommendedTitle")}</div>
        <p className="mt-1 text-[13px] leading-relaxed text-ink">
          {advice.kind === "askErick"
            ? t("setup.plans.askErick", { email: SUPPORT_EMAIL })
            : advice.kind === "plan" && advice.plan === "gemini"
              ? t("setup.plans.mainGemini")
            : advice.kind === "startLocal"
              ? t("setup.plans.startLocal")
              : advice.localBackup
                ? t("setup.plans.mainWithBackup", { plan: planName(advice.plan, chibitek) })
                : t("setup.plans.main", { plan: planName(advice.plan, chibitek) })}
        </p>
      </div>
      <WhatIsThis>
        <p>{t("setup.plans.what1")}</p>
        <p>{t("setup.plans.what2")}</p>
      </WhatIsThis>
    </div>
  );
}

function PlanGrid({ plans, picks, chibitek = false, onToggle, label }: { plans: readonly PlanId[]; picks: readonly PlanId[]; chibitek?: boolean; onToggle: (plan: PlanId) => void; label: string }) {
  return (
    <div role="group" aria-label={label} className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
      {plans.map((plan) => {
        const picked = picks.includes(plan);
        return (
          <button
            key={plan}
            type="button"
            role="checkbox"
            aria-checked={picked}
            aria-label={planName(plan, chibitek)}
            aria-describedby={`plan-detail-${plan}`}
            data-plan={plan}
            onClick={() => onToggle(plan)}
            className={cn(
              "relative flex min-h-[92px] flex-col items-start gap-2 rounded-xl border p-3 text-left transition-[border-color,background-color,transform] active:scale-[0.98]",
              picked ? "border-accent bg-accent/10" : "border-hairline/50 bg-card hover:bg-raised/40",
            )}
          >
            <span className="flex size-9 items-center justify-center rounded-lg bg-inset">{planMark(plan)}</span>
            <span className="text-[13px] font-semibold leading-tight text-ink">{planName(plan, chibitek)}</span>
            <span id={`plan-detail-${plan}`} className="text-[11.5px] leading-snug text-ink-secondary">{t((chibitek ? `setup.plan.${plan}.chibitekDetail` : `setup.plan.${plan}.detail`) as LocaleKey)}</span>
            {picked && (
              <span className="absolute right-2 top-2 flex size-5 items-center justify-center rounded-full bg-accent text-white" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
