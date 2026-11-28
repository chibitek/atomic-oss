// Step 7 (optional): Google and Microsoft accounts. The same sign-in cards as
// Settings → Accounts, plus the one thing people worry about: bots get only
// the access you turn on, bot by bot.
import { useEffect } from "react";
import { t } from "@/lib/i18n";
import { emailInDomain } from "@/lib/setup-wizard";
import { ProviderCard, useConnectedAccounts } from "../../AccountsSettings";
import { WhatIsThis } from "../parts";

export function AccountsStep({ onConnected, onSkip, sameAsGemini = false, domain = null }: {
  onConnected: () => void;
  /** Carry on without an account: a refused or abandoned sign-in is never a dead end. */
  onSkip?: () => void;
  sameAsGemini?: boolean;
  domain?: string | null;
}) {
  const { status: allStatus, error, refresh } = useConnectedAccounts();
  // Setup is the company sign-ins; Apple data is added in Settings → Accounts.
  const status = allStatus && { ...allStatus, providers: allStatus.providers.filter((provider) => provider.id !== "apple") };
  // With a company domain (MDM GoogleDomain), only a Google account in that
  // domain counts; another one gets a plain warning.
  const inDomain = (provider: string, email: string) => provider !== "google" || emailInDomain(email, domain);
  const connected = status?.providers.some((provider) => provider.accounts.some((account) => inDomain(provider.id, account.email))) ?? false;
  const wrong = status?.providers.flatMap((provider) => provider.accounts.filter((account) => !inDomain(provider.id, account.email))) ?? [];
  useEffect(() => {
    if (connected) onConnected();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connected]);
  const storageReady = status?.storage !== "unavailable";
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.accounts.intro")}</p>
      {sameAsGemini && <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-ink">{domain ? t("setup.accounts.sameAccountDomain", { domain }) : t("setup.accounts.sameAccount")}</p>}
      <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.accounts.perBot")}</p>
      {wrong.length > 0 && domain && (
        <p role="alert" className="mt-3 rounded-xl border border-danger/25 bg-danger/10 px-3 py-2.5 text-[12.5px] leading-relaxed text-ink">
          {t("setup.google.wrongDomain", { domain, email: wrong[0]!.email })}
        </p>
      )}
      <div className="mt-4 flex flex-col gap-3">
        {!status && (error ? <p role="alert" className="text-[12.5px] text-danger">{t("setup.accounts.loadFailed")}</p> : <p className="text-[12.5px] text-ink-secondary">{t("accounts.loading")}</p>)}
        {status?.providers.map((provider) => (
          <ProviderCard key={provider.id} provider={provider} storageReady={storageReady} onChanged={refresh} onGiveUp={onSkip} />
        ))}
      </div>
      {onSkip && <p className="mt-3 text-[12.5px] text-ink-secondary">{t("setup.accounts.optional")}</p>}
      <WhatIsThis>
        <p>{t("setup.accounts.what")}</p>
      </WhatIsThis>
    </div>
  );
}
