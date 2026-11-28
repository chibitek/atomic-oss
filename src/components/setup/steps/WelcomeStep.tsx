// Step 1: your name, and whether you work at Chibitek. Chibitek's defaults
// (its engine and company tools) are already in place on a new install
// (electron/chibitek-defaults.mjs); the answer only shapes the advice later,
// such as who to ask about a company plan. Signed in with Chibitek (Stiki),
// Atomic already knows the person's name and company: the screen greets them
// by first name with their company's logo and skips the Chibitek question.
import { t } from "@/lib/i18n";
import type { WelcomeIdentity } from "@/lib/setup-wizard";
import { cn } from "@/lib/cn";
import { inputClass } from "../../onboarding/beats/shared";
import { WhatIsThis } from "../parts";
import { AnimatedChibiMark } from "../../AnimatedChibiMark";

export function WelcomeStep({
  name,
  chibitek,
  identity = {},
  onName,
  onChibitek,
}: {
  name: string;
  identity?: WelcomeIdentity;
  chibitek: boolean | undefined;
  onName: (name: string) => void;
  onChibitek: (value: boolean) => void;
}) {
  return (
    <div className="flex flex-col">
      {identity.companyLogo ? (
        <img src={identity.companyLogo} alt={identity.company ?? ""} className="mb-3 h-24 max-w-[260px] self-center object-contain" />
      ) : (
        <AnimatedChibiMark size={96} className="mb-3 self-center" />
      )}
      {identity.company && <p className="mb-2 text-[15px] font-medium text-ink">{t("setup.welcome.team", { company: identity.company })}</p>}
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.welcome.intro")}</p>
      <label htmlFor="setup-name" className="mt-5 text-[12px] font-medium text-ink-secondary">
        {t("setup.welcome.nameLabel")}
      </label>
      <input
        id="setup-name"
        autoFocus
        type="text"
        value={name}
        maxLength={80}
        autoComplete="name"
        onChange={(event) => onName(event.target.value)}
        placeholder={t("onboarding.name")}
        className={cn("mt-1.5", inputClass)}
      />
      {identity.chibitek === undefined && <fieldset className="mt-5">
        <legend className="text-[12px] font-medium text-ink-secondary">{t("setup.welcome.chibitekQuestion")}</legend>
        <div role="radiogroup" aria-label={t("setup.welcome.chibitekQuestion")} className="mt-2 grid grid-cols-2 gap-2">
          {([true, false] as const).map((value) => (
            <button
              key={String(value)}
              type="button"
              role="radio"
              aria-checked={chibitek === value}
              onClick={() => onChibitek(value)}
              className={cn(
                "rounded-xl border px-3 py-2.5 text-[13.5px] font-medium transition-colors",
                chibitek === value ? "border-accent bg-accent/10 text-ink" : "border-hairline/50 bg-card text-ink-secondary hover:bg-raised/50 hover:text-ink",
              )}
            >
              {value ? t("setup.welcome.yes") : t("setup.welcome.no")}
            </button>
          ))}
        </div>
        {chibitek && <p className="mt-2 text-[12px] text-ink-secondary">{t("setup.welcome.chibitekYes")}</p>}
      </fieldset>}
      <WhatIsThis>
        <p>{t("setup.welcome.what")}</p>
      </WhatIsThis>
    </div>
  );
}
