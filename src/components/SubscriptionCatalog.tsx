// Settings > AI & accounts > Subscriptions: one card for every AI
// subscription (shared/subscription-catalog.ts), first on the tab. A card
// signs in, adds another account (Company or Personal), or says plainly why
// that subscription cannot be used here yet. Every account is its own engine,
// so a subscription bot is made for it (shared/subscription-bots.ts) and a
// Personal one serves only the Private Bot.
import { useCallback, useEffect, useState } from "react";
import { ArrowUpRight, Loader2, Plus } from "lucide-react";

import { api, useStore, type InstanceInfo } from "@/state/store";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { cn } from "@/lib/cn";
import { SUBSCRIPTION_CATALOG, type SubscriptionCatalogEntry, type SubscriptionLogo } from "../../shared/subscription-catalog";
import { AccountTest } from "./AccountTest";
import { AccountItem, AddAccountForm, type AccountRow, type ProviderRow } from "./ProviderAccounts";
import { ApiKeyRow, keySaved, mainKeySection } from "./ApiKeys";
import { MonogramLogo, ProviderLogo } from "./ProviderLogos";
import { PresetProviderMark, ProviderMark } from "./ProviderIcons";
import { EngineSetup } from "./EngineSetup";
import { engineReady } from "./EngineLibrary";
import { InstanceOwnerTag } from "./PersonalBot";
import { NameAccountsNotice } from "./NameAccountsNotice";
import { termsLabel } from "@/lib/billing-copy";
import { PlanCreditRow, type PlanCreditFields } from "./PlanCreditRow";
import { accountProvider, planTerms } from "../../shared/provider-accounts";

function Logo({ logo }: { logo: SubscriptionLogo }) {
  switch (logo.kind) {
    case "bot": return <ProviderLogo provider={logo.id} size={22} />;
    case "driver": return <ProviderMark driverKind={logo.driver} size={22} />;
    case "preset": return <PresetProviderMark preset={logo.preset} size={22} />;
    case "letter": return <MonogramLogo letter={logo.letter} size={20} />;
  }
}

const key = (value: string) => value as LocaleKey;

/** Who a signed-in engine reports it is; nothing for one that is signed out. */
function accountOf(instances: InstanceInfo[], instanceId: string) {
  const instance = instances.find((candidate) => candidate.instanceId === instanceId);
  return instance?.snapshot.authenticated === true ? instance.snapshot.account : undefined;
}

/** Plain-language reasons and plan names come from the language pack. */
export function planLine(entry: SubscriptionCatalogEntry): string {
  return t(key(`subscriptions.plans.${entry.id}`));
}

function DataAccessNote({ entry }: { entry: SubscriptionCatalogEntry }) {
  const { dispatch } = useStore();
  if (!entry.dataAccess) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-inset/70 px-3 py-2 text-[12px] leading-relaxed text-ink-secondary" data-data-access={entry.dataAccess}>
      <span className="min-w-0 flex-1 basis-60">{t(key(`subscriptions.dataAccess.${entry.dataAccess}`))}</span>
      <button type="button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "accounts" })}
        className="shrink-0 font-medium text-accent hover:underline">
        {t("subscriptions.openDataAccess")}
      </button>
    </div>
  );
}

function CardFrame({ entry, status, children }: { entry: SubscriptionCatalogEntry; status?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col rounded-2xl border border-hairline/50 bg-card px-4 py-3.5 sm:px-5" data-subscription={entry.id}
      aria-labelledby={`subscription-${entry.id}`}>
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-hairline/30 bg-panel" aria-hidden="true"><Logo logo={entry.logo} /></span>
        <div className="min-w-0 flex-1">
          <h3 id={`subscription-${entry.id}`} className="text-[14.5px] font-semibold tracking-[-0.01em] text-ink">{entry.name}</h3>
          <p className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">{planLine(entry)}</p>
        </div>
        {status}
      </div>
      {children}
    </section>
  );
}

function PlansLink({ entry }: { entry: SubscriptionCatalogEntry }) {
  if (!entry.plansUrl) return null;
  return (
    <a href={entry.plansUrl} target="_blank" rel="noopener noreferrer" className="inline-flex shrink-0 items-center gap-0.5 text-[12px] text-accent hover:underline">
      {t("subscriptions.seePlans")}<ArrowUpRight size={12} aria-hidden="true" />
    </a>
  );
}

function UnavailableCard({ entry }: { entry: SubscriptionCatalogEntry }) {
  return (
    <CardFrame entry={entry} status={<span className="shrink-0 rounded-full bg-control px-2 py-1 text-[11px] font-medium text-ink-secondary" data-not-available>{t("subscriptions.notAvailable")}</span>}>
      <p className="mt-2.5 text-[12.5px] leading-relaxed text-ink-secondary" data-unavailable-reason>{t(key(`subscriptions.unavailable.${entry.id}`))}</p>
      <DataAccessNote entry={entry} />
    </CardFrame>
  );
}

function AccountCard({ entry, provider, onChanged }: { entry: SubscriptionCatalogEntry; provider: ProviderRow | undefined; onChanged: () => Promise<void> }) {
  const { state } = useStore();
  const [adding, setAdding] = useState(false);
  const accounts = provider?.accounts ?? [];
  // Ollama Cloud and OpenCode Go keep the key saved before accounts existed
  // as the plan's first row, exactly as on the old accounts list.
  const mainKey = provider?.kind === "apiKey" ? mainKeySection(provider.id) : undefined;
  const mainKeyReady = mainKey !== undefined && keySaved(state.config, mainKey.section);
  const any = accounts.length > 0 || mainKeyReady;
  const signedIn = mainKeyReady || accounts.some((account) => provider?.kind === "apiKey" ? account.keyConfigured === true : account.signedIn === true);
  // An included monthly credit (Ollama) says what happens to unused credit.
  const registered = provider ? accountProvider(provider.id) : undefined;
  const credited = registered !== undefined && planTerms(registered).kind === "includedCredit";
  const terms = registered ? termsLabel(planTerms(registered)) : undefined;
  const main = (provider as (ProviderRow & { main?: { instanceId: string } & PlanCreditFields }) | undefined)?.main;
  return (
    <CardFrame entry={entry} status={signedIn ? <span className="shrink-0 rounded-full bg-success/10 px-2 py-1 text-[11px] font-medium text-success">{t("providerAccounts.signedIn")}</span> : undefined}>
      {entry.id === "gemini" && <p className="mt-2 text-[12px] leading-relaxed text-ink-secondary">{t("subscriptions.workspaceNote.gemini")}</p>}
      {terms && <p className="mt-2 text-[12px] leading-relaxed text-ink-secondary" data-plan-terms>{terms}</p>}
      {provider && (accounts.length > 0 || mainKey) && (
        <ul className="mt-2">
          {mainKey && (
            <li className="py-2.5" data-main-key={mainKey.section}>
              <ApiKeyRow section={mainKey.section} testProvider={main && mainKeyReady ? undefined : mainKey.test} mainKey />
              {main && mainKeyReady && <AccountTest instanceId={main.instanceId} account={accountOf(state.instances, main.instanceId)} onTested={onChanged} className="mt-1.5" />}
              {main && mainKeyReady && <PlanCreditRow instanceId={main.instanceId} planCreditUsd={main.planCreditUsd} planCredit={main.planCredit} onChanged={onChanged} />}
            </li>
          )}
          {accounts.map((account: AccountRow & PlanCreditFields) => <AccountItem key={account.instanceId} provider={provider} account={account} onChanged={onChanged}
            extra={credited ? <PlanCreditRow instanceId={account.instanceId} planCreditUsd={account.planCreditUsd} planCredit={account.planCredit} onChanged={onChanged} /> : undefined} />)}
        </ul>
      )}
      {provider && adding && (
        <AddAccountForm provider={{ ...provider, label: entry.name }} onCancel={() => setAdding(false)} onDone={async () => { setAdding(false); await onChanged(); }} />
      )}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {provider && !adding && (
          <button type="button" onClick={() => setAdding(true)} data-add-account={entry.id}
            className={cn("flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px]", any
              ? "border border-hairline/40 text-ink-secondary hover:bg-raised/50 hover:text-ink"
              : "bg-accent font-medium text-white hover:opacity-90")}>
            <Plus size={13} aria-hidden="true" />{t(any ? "subscriptions.addAnother" : "subscriptions.signIn")}
          </button>
        )}
        <span className="flex-1" />
        <PlansLink entry={entry} />
      </div>
      <DataAccessNote entry={entry} />
    </CardFrame>
  );
}

/** Rename an engine on this computer, so two accounts of one provider can be told apart. */
function RenameEngine({ instance, onChanged }: { instance: InstanceInfo; onChanged: () => Promise<void> }) {
  const [value, setValue] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    const next = value?.trim();
    if (!next || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/provider-accounts/${encodeURIComponent(instance.instanceId)}`, { method: "PATCH", body: JSON.stringify({ displayName: next }) });
      setValue(null);
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  if (instance.readOnly) return null;
  return value === null ? (
    <button type="button" onClick={() => setValue(instance.displayName)} className="text-[12px] text-ink-secondary hover:text-ink">{t("providerAccounts.rename")}</button>
  ) : (
    <form className="mt-2 flex w-full gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <input value={value} onChange={(event) => setValue(event.target.value)} maxLength={80} aria-label={t("providerAccounts.name")} disabled={busy}
        className="min-w-0 flex-1 rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink focus:border-accent/60 focus:outline-none" />
      <button type="submit" disabled={busy || !value.trim()} className="rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
        {busy ? <Loader2 size={13} className="animate-spin" /> : t("common.save")}
      </button>
      {error && <p role="alert" className="basis-full text-[12px] text-danger">{error}</p>}
    </form>
  );
}

function EngineCard({ entry, instances, onChanged }: { entry: SubscriptionCatalogEntry; instances: InstanceInfo[]; onChanged: () => Promise<void> }) {
  const [signingIn, setSigningIn] = useState(false);
  const instance = instances[0];
  const ready = !!instance && engineReady(instance) && instance.snapshot.authenticated !== false;
  return (
    <CardFrame entry={entry} status={ready ? <span className="shrink-0 rounded-full bg-success/10 px-2 py-1 text-[11px] font-medium text-success">{t("providerAccounts.signedIn")}</span> : undefined}>
      {instance ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
          <span className="font-medium text-ink">{instance.label ?? instance.displayName}</span>
          <InstanceOwnerTag instance={instance} />
          <span className="flex-1" />
          <RenameEngine instance={instance} onChanged={onChanged} />
        </div>
      ) : <p className="mt-2 text-[12.5px] text-ink-secondary">{t("subscriptions.engineMissing", { name: entry.name })}</p>}
      <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">{t("subscriptions.oneAccount", { name: entry.name })}</p>
      {instance && <AccountTest instanceId={instance.instanceId} account={accountOf(instances, instance.instanceId)} onTested={onChanged} className="mt-2" />}
      {instance && !ready && signingIn && <div className="mt-2"><EngineSetup instance={instance} unframed /></div>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {instance && !ready && !signingIn && (
          <button type="button" onClick={() => setSigningIn(true)} data-engine-sign-in={entry.id}
            className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90">
            {t("subscriptions.signIn")}
          </button>
        )}
        <span className="flex-1" />
        <PlansLink entry={entry} />
      </div>
    </CardFrame>
  );
}

/** Every subscription card, in catalog order. `providers` is the
 * /api/provider-accounts listing; null while it loads. */
export function SubscriptionCards({ providers, instances, onChanged }: {
  providers: ProviderRow[] | null;
  instances: InstanceInfo[];
  onChanged: () => Promise<void>;
}) {
  return (
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))] items-start gap-3" data-subscription-catalog>
      {SUBSCRIPTION_CATALOG.map((entry) => {
        const signIn = entry.signIn;
        if (signIn.kind === "unavailable") return <UnavailableCard key={entry.id} entry={entry} />;
        if (signIn.kind === "engine") {
          return <EngineCard key={entry.id} entry={entry} instances={instances.filter((instance) => instance.driverKind === signIn.driver && !instance.readOnly)} onChanged={onChanged} />;
        }
        const provider = providers?.find((row) => row.id === signIn.provider);
        if (!provider && providers) return <UnavailableCard key={entry.id} entry={entry} />;
        return <AccountCard key={entry.id} entry={entry} provider={provider} onChanged={onChanged} />;
      })}
    </div>
  );
}

export function SubscriptionCatalog() {
  const { state, refreshInstances } = useStore();
  const [providers, setProviders] = useState<ProviderRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const listing: { providers: ProviderRow[] } = await api("/api/provider-accounts");
      setProviders(listing.providers);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  // A sign-in that finished on an engine card shows here too.
  useEffect(() => { void load(); }, [load, state.instances]);

  const changed = useCallback(async () => {
    await Promise.all([load(), Promise.resolve(refreshInstances()).catch(() => {})]);
  }, [load, refreshInstances]);

  return (
    <section className="flex flex-col gap-3" aria-labelledby="subscriptions-title">
      <div>
        <h1 id="subscriptions-title" className="text-[22px] font-semibold tracking-tight text-ink">{t("subscriptions.title")}</h1>
        <p className="mt-2 max-w-xl text-[13px] leading-relaxed text-ink-secondary">{t("subscriptions.intro")}</p>
      </div>
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      {providers === null && !error && <Loader2 size={14} className="animate-spin text-ink-secondary" />}
      <NameAccountsNotice instances={state.instances} />
      <SubscriptionCards providers={providers} instances={state.instances} onChanged={changed} />
    </section>
  );
}
