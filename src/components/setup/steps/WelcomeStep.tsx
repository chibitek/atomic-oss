// Step 1: your name, and the chieOS sign-in for people who subscribe. Anyone
// chieOS recognises can sign in here, and Atomic then connects their chieOS
// apps (Nexus, Mochii) and already knows the person's name and company: the
// screen greets them by first name with their company's logo. The sign-in is
// optional; Atomic works without a subscription.
import type { ReactNode } from "react";
import { t } from "@/lib/i18n";
import type { WelcomeIdentity } from "@/lib/setup-wizard";
import { cn } from "@/lib/cn";
import { inputClass } from "../../onboarding/beats/shared";
import { WhatIsThis } from "../parts";
import { AnimatedChibiMark } from "../../AnimatedChibiMark";

export function WelcomeStep({
  name,
  identity = {},
  onName,
  signIn,
}: {
  name: string;
  identity?: WelcomeIdentity;
  onName: (name: string) => void;
  /** The chieOS sign-in panel; absent where there is none (a browser). */
  signIn?: ReactNode;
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
      {signIn && <div className="mt-5">{signIn}</div>}
      <WhatIsThis>
        <p>{t("setup.welcome.what")}</p>
      </WhatIsThis>
    </div>
  );
}
