// Settings → Engines → AI provider accounts. Every account is its own engine,
// so a bot can be set to one account and fall back to another. API keys are
// write-only: the packaged app seals them in the OS-backed store, other
// clients send them to the server, and the listing only says whether one is
// saved.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2, Plus } from "lucide-react";
import { api, isElevationCancelled, useStore } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { billingLabel, planNote } from "@/lib/billing-copy";
import type { Billing } from "../../shared/provider-accounts";
import type { ProviderIconPreset } from "../../shared/provider-icon";
import { ApiKeyRow, mainKeySection } from "./ApiKeys";
import { ConfirmDialog } from "./ConfirmDialog";
import { PresetProviderMark, ProviderMark } from "./ProviderIcons";
import { CommandLine } from "./SettingsPrimitives";
import { EngineOwnerTag } from "./PersonalBot";
import { EngineSetup } from "./EngineSetup";
import type { EngineOwner } from "../../shared/personal-bot";
import { saveKey } from "@/lib/save-instance-key";
import { SetupFields, setupBody, setupReady, type SetupAsk, type SetupValue } from "./SetupFields";
import { OwnerChoice } from "./OwnerChoice";
import { DeviceSignInForm } from "./DeviceSignInForm";
import { KeylessForm } from "./KeylessForm";
export { OwnerChoice };

export interface AccountRow {
  instanceId: string;
  displayName: string;
  removable: boolean;
  signedIn: boolean | null;
  /** The engine runs here (installed); false means it still needs setting up. */
  available?: boolean;
  keyConfigured?: boolean;
  signInCommand?: string;
  /** Company or Personal (shared/personal-bot.ts); absent on older servers. */
  owner?: EngineOwner;
  ownerLocked?: boolean;
}

export interface ProviderRow {
  id: string;
  kind: "apiKey" | "signIn";
  label: string;
  billing: Billing;
  driver: string;
  icon?: ProviderIconPreset;
  keyUrl?: string;
  signupUrl?: string;
  keyTest?: { provider: string; url?: string };
  /** Signs in with a device code instead of a pasted key (GitHub Copilot). */
  deviceSignIn?: "githubCopilot"; keyless?: boolean; setup?: SetupAsk;
  accounts: AccountRow[];
}

interface KeyVerdict { ok: boolean; reason?: string }

const inputClass = "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none disabled:opacity-50";
const quietButton = "rounded-lg border border-hairline/40 px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 hover:text-ink disabled:cursor-not-allowed disabled:opacity-50";


/** Add an account (the Add form below and the setup wizard): Electron seals
 * the key itself after the account exists; elsewhere the server receives it.
 * If sealing fails or the key confirmation is cancelled, the new account is
 * removed again so no keyless account is left behind. */
export async function addProviderAccount(provider: { id: string; kind: "apiKey" | "signIn" }, displayName: string, key: string, owner?: EngineOwner, setup: { url?: string; model?: string } = {}): Promise<{ instanceId: string }> {
  const needsKey = provider.kind === "apiKey";
  const sealed = needsKey && Boolean(window.ogb?.setInstanceKey);
  const created: { instanceId: string } = await api("/api/provider-accounts", {
    method: "POST", // The owner tag is kept apart from the account's credentials.
    body: JSON.stringify({ provider: provider.id, displayName, ...(owner ? { owner } : {}), ...setup, ...(needsKey && !sealed ? { key } : {}) }),
  });
  if (sealed) await saveKey(created.instanceId, key).catch(async (cause: unknown) => {
    await api(`/api/provider-accounts/${encodeURIComponent(created.instanceId)}`, { method: "DELETE" }).catch(() => {});
    throw cause;
  });
  return created;
}

function verdictText(verdict: KeyVerdict): string {
  if (verdict.ok) return t("providerAccounts.testOk");
  return verdict.reason === "rejected" ? t("providerAccounts.testRejected")
    : verdict.reason === "unreachable" ? t("providerAccounts.testUnreachable") : t("providerAccounts.testUnexpected");
}

function ProviderIcon({ provider }: { provider: ProviderRow }) {
  return provider.icon
    ? <PresetProviderMark preset={provider.icon} size={18} />
    : <ProviderMark driverKind={provider.driver} size={18} />;
}


/** The form that adds an account: a device-code sign-in (GitHub Copilot), else a key or a CLI sign-in. */
export function AddAccountForm(props: { provider: ProviderRow; onDone: () => Promise<void>; onCancel: () => void }) {
  return props.provider.keyless ? <KeylessForm {...props} /> : props.provider.deviceSignIn ? <DeviceSignInForm {...props} /> : <KeyOrSignInForm {...props} />;
}

function KeyOrSignInForm({ provider, onDone, onCancel }: { provider: ProviderRow; onDone: () => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<string | null>(null);
  const [owner, setOwner] = useState<EngineOwner>("company");
  const [setup, setSetup] = useState<SetupValue>({ url: "", model: provider.setup?.model?.required ? "" : provider.setup?.model?.example ?? "" });
  const needsKey = provider.kind === "apiKey";

  const test = async () => {
    if (!provider.keyTest || !key.trim() || busy) return;
    setBusy("test");
    setVerdict(null);
    try {
      const result: KeyVerdict = await api("/api/keys/test", {
        method: "POST",
        body: JSON.stringify({ provider: provider.keyTest.provider, key: key.trim(), ...(provider.keyTest.url ? { url: provider.keyTest.url } : {}) }),
      });
      setVerdict(verdictText(result));
    } catch (cause) {
      setVerdict(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (busy || !name.trim() || (needsKey && !key.trim())) return;
    setBusy("save");
    setError(null);
    try {
      await addProviderAccount(provider, name.trim(), key.trim(), owner, setupBody(provider.setup, setup));
      await onDone();
    } catch (cause) {
      setError(isElevationCancelled(cause) ? null : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  };

  return (
    <form className="mt-3 flex flex-col gap-2 rounded-xl border border-hairline/40 p-3" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
        {t("providerAccounts.name")}
        <input value={name} onChange={(event) => setName(event.target.value)} maxLength={80} required disabled={busy !== null}
          placeholder={t("providerAccounts.namePlaceholder")} className={inputClass} />
      </label>
      {needsKey && (
        <label className="flex flex-col gap-1 text-[12px] text-ink-secondary">
          {t("providerAccounts.key")}
          <input type="password" value={key} onChange={(event) => { setKey(event.target.value); setVerdict(null); }} autoComplete="off"
            disabled={busy !== null} placeholder={t("providerAccounts.keyPlaceholder")} className={inputClass} />
        </label>
      )}
      <SetupFields ask={provider.setup} value={setup} onChange={setSetup} disabled={busy !== null} />
      {needsKey && provider.keyUrl && (
        <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer" className="w-fit text-[12px] text-accent hover:underline">
          {t("providerAccounts.getKey", { provider: provider.label })}
        </a>
      )}
      {!needsKey && <p className="text-[12px] leading-relaxed text-ink-secondary">{t("providerAccounts.signInHint")}</p>}
      <OwnerChoice value={owner} onChange={setOwner} disabled={busy !== null} />
      {verdict && <p role="status" className="text-[12px] text-ink-secondary">{verdict}</p>}
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} disabled={busy !== null} className="rounded-lg px-3 py-1.5 text-[12px] text-ink-secondary hover:bg-raised/50 disabled:opacity-50">
          {t("common.cancel")}
        </button>
        {needsKey && provider.keyTest && (
          <button type="button" onClick={() => void test()} disabled={busy !== null || !key.trim()} className={quietButton}>
            {busy === "test" ? t("keys.testing") : t("keys.test")}
          </button>
        )}
        <button type="submit" disabled={busy !== null || !name.trim() || (needsKey && !key.trim()) || !setupReady(provider.setup, setup)}
          className="flex items-center gap-1.5 rounded-lg bg-raised px-3 py-1.5 text-[12px] text-ink hover:bg-raised-hover disabled:opacity-50">
          {busy === "save" && <Loader2 size={13} className="animate-spin" />}
          {t("providerAccounts.add")}
        </button>
      </div>
    </form>
  );
}

export function AccountItem({ provider, account, onChanged, extra }: { provider: ProviderRow; account: AccountRow; onChanged: () => Promise<void>; extra?: ReactNode }) {
  const { state } = useStore();
  const [mode, setMode] = useState<"rename" | "key" | null>(null);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [verdict, setVerdict] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const instance = state.instances.find((candidate) => candidate.instanceId === account.instanceId);
  // Sign in inside Atomic when the engine can (Google through Antigravity,
  // ChatGPT's device code, Claude's code) or still needs installing; else
  // the CLI's own command, which carries this account's folder.
  const inApp = provider.kind === "signIn" && instance !== undefined && (
    instance.snapshot.state !== "available" || instance.authentication !== undefined || instance.claudeAccount !== undefined || !account.signInCommand);
  const assigned = state.bots.filter((bot) => bot.modelSelection.instanceId === account.instanceId).length;
  const status = provider.kind === "apiKey"
    ? provider.keyless ? t(provider.id === "vertexAi" ? "keyless.usesGcloud" : "keyless.noKeyNeeded") : account.keyConfigured ? t("providerAccounts.keySaved") : t("providerAccounts.noKey")
    : account.signedIn === true ? t("providerAccounts.signedIn")
      : account.signedIn === false ? t("providerAccounts.notSignedIn")
        : account.available === false ? t("onboarding.engines.needsSetup") : t("providerAccounts.statusUnknown");
  const ready = provider.kind === "apiKey" ? account.keyConfigured === true : account.signedIn === true;

  const run = async (work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      setMode(null);
      setValue("");
      await onChanged();
    } catch (cause) {
      setError(isElevationCancelled(cause) ? null : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    const next = value.trim();
    if (!next) return;
    if (mode === "rename") {
      void run(() => api(`/api/provider-accounts/${encodeURIComponent(account.instanceId)}`, { method: "PATCH", body: JSON.stringify({ displayName: next }) }));
    } else if (mode === "key") {
      void run(() => saveKey(account.instanceId, next));
    }
  };

  const testSaved = async () => {
    if (busy) return;
    setBusy(true);
    setVerdict(null);
    try {
      const result: KeyVerdict = await api(`/api/provider-accounts/${encodeURIComponent(account.instanceId)}/test`, { method: "POST", body: "{}" });
      setVerdict(verdictText(result));
    } catch (cause) {
      setVerdict(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const remove = () => {
    setConfirmRemove(false);
    void run(async () => {
      await api(`/api/provider-accounts/${encodeURIComponent(account.instanceId)}`, { method: "DELETE" });
      // The server forgot the key; the sealed desktop copy goes too.
      if (provider.kind === "apiKey" && window.ogb?.setInstanceKey) await window.ogb.setInstanceKey(account.instanceId, "");
    });
  };

  return (
    <li className="border-t border-hairline/30 py-2.5 first:border-t-0">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]">
        <span className="min-w-0 break-words font-medium text-ink">{account.displayName}</span>
        <span className={cn("text-[12px]", ready ? "text-success" : "text-ink-secondary")}>{status}</span>
        <EngineOwnerTag instanceId={account.instanceId} owner={account.owner} locked={account.ownerLocked} onChanged={onChanged} />
        <span className="flex-1" />
        <button type="button" disabled={busy} onClick={() => { setMode(mode === "rename" ? null : "rename"); setValue(account.displayName); }} className={quietButton}>
          {t("providerAccounts.rename")}
        </button>
        {provider.kind === "apiKey" && !provider.keyless && (
          <button type="button" disabled={busy} onClick={() => { setMode(mode === "key" ? null : "key"); setValue(""); }} className={quietButton}>
            {account.keyConfigured ? t("providerAccounts.replaceKey") : t("providerAccounts.addKey")}
          </button>
        )}
        {provider.kind === "apiKey" && provider.keyTest && account.keyConfigured && (
          <button type="button" disabled={busy} onClick={() => void testSaved()} className={quietButton}>{t("keys.test")}</button>
        )}
        {account.removable && (
          <button type="button" disabled={busy || assigned > 0} onClick={() => setConfirmRemove(true)} className={cn(quietButton, "text-danger hover:text-danger")}>
            {t("providerAccounts.remove")}
          </button>
        )}
      </div>
      {account.removable && assigned > 0 && <p className="mt-1 text-[11.5px] text-ink-secondary">{t("providerAccounts.assigned", { count: String(assigned) })}</p>}
      {mode && (
        <form className="mt-2 flex gap-2" onSubmit={(event) => { event.preventDefault(); submit(); }}>
          <input
            type={mode === "key" ? "password" : "text"}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="off"
            maxLength={mode === "rename" ? 80 : 4096}
            aria-label={mode === "rename" ? t("providerAccounts.name") : t("providerAccounts.key")}
            placeholder={mode === "key" ? t("providerAccounts.keyPlaceholder") : undefined}
            disabled={busy}
            className={inputClass}
          />
          <button type="submit" disabled={busy || !value.trim()} className="flex w-[72px] shrink-0 items-center justify-center rounded-lg bg-control py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            {busy ? <Loader2 size={13} className="animate-spin" /> : t("common.save")}
          </button>
        </form>
      )}
      {account.signedIn !== true && inApp && instance && (signingIn
        ? <div className="mt-2" data-account-sign-in={account.instanceId}><EngineSetup instance={instance} unframed /></div>
        : <button type="button" onClick={() => setSigningIn(true)} className="mt-2 rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white hover:opacity-90" data-account-sign-in-button={account.instanceId}>
          {t("subscriptions.signIn")}
        </button>)}
      {provider.kind === "signIn" && account.signedIn !== true && !inApp && account.signInCommand && (
        <div className="mt-2 space-y-1.5">
          <p className="text-[12px] leading-relaxed text-ink-secondary">{t("providerAccounts.signInSteps")}</p>
          <CommandLine command={account.signInCommand} copyLabel={t("engineSetup.copyCommand")} />
        </div>
      )}
      {extra}{verdict && <p role="status" className="mt-1 text-[12px] text-ink-secondary">{verdict}</p>}
      {error && <p role="alert" className="mt-1 text-[12px] text-danger">{error}</p>}
      <ConfirmDialog
        open={confirmRemove}
        title={t("providerAccounts.removeTitle", { name: account.displayName })}
        body={provider.kind === "apiKey" ? t("providerAccounts.removeKeyHint") : t("providerAccounts.removeSignInHint")}
        confirmLabel={t("providerAccounts.remove")}
        tone="neutral"
        onCancel={() => setConfirmRemove(false)}
        onConfirm={remove}
      />
    </li>
  );
}

export function ProviderCard({ provider, onChanged }: { provider: ProviderRow; onChanged: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  // Ollama Cloud and OpenCode Go keep the key saved before accounts existed;
  // it stays where it was and shows here as the card's first row.
  const mainKey = provider.kind === "apiKey" ? mainKeySection(provider.id) : undefined;
  return (
    <div className="rounded-2xl border border-hairline/50 bg-card px-4 py-3 sm:px-5">
      <div className="flex items-center gap-2.5">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-control"><ProviderIcon provider={provider} /></span>
        <span className="min-w-0 flex-1 text-[14px] font-medium text-ink">{provider.label}</span>
        {provider.signupUrl && (
          <a href={provider.signupUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[12px] text-accent hover:underline">
            {t(provider.kind === "signIn" ? "providerAccounts.getSubscription" : provider.billing === "free" ? "providerAccounts.signUpFree" : "providerAccounts.getPlan")}
          </a>
        )}
        {provider.kind === "apiKey" && provider.keyUrl && !provider.deviceSignIn && !provider.keyless && (
          <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[12px] text-accent hover:underline">
            {t(provider.billing === "subscription" ? "providerAccounts.getPlanKey" : "providerAccounts.getApiKey")}
          </a>
        )}
        {!adding && (
          <button type="button" onClick={() => setAdding(true)} className={cn(quietButton, "flex items-center gap-1.5")}>
            <Plus size={13} />{t("providerAccounts.add")}
          </button>
        )}
      </div>
      <p className="mt-1.5 text-[12px] leading-relaxed text-ink-secondary">
        {billingLabel(provider.billing, provider.deviceSignIn ? "signIn" : provider.kind, provider.id)}
        {provider.billing === "subscription" && planNote(provider.id) ? ` · ${planNote(provider.id)}` : ""}
      </p>
      {(mainKey || provider.accounts.length > 0) && (
        <ul className="mt-2">
          {mainKey && (
            <li className="py-2.5" data-main-key={mainKey.section}>
              <ApiKeyRow section={mainKey.section} testProvider={mainKey.test} mainKey />
            </li>
          )}
          {provider.accounts.map((account) => <AccountItem key={account.instanceId} provider={provider} account={account} onChanged={onChanged} />)}
        </ul>
      )}
      {adding && (
        <AddAccountForm provider={provider} onCancel={() => setAdding(false)} onDone={async () => { setAdding(false); await onChanged(); }} />
      )}
    </div>
  );
}

/** The provider cards paid one way. Claude subscriptions keep their own Add
 * Claude account form, so they are not repeated here. */
export function ProviderAccountList({ providers, billing, onChanged }: { providers: ProviderRow[]; billing: Billing; onChanged: () => Promise<void> }) {
  return <>
    {providers.filter((provider) => provider.billing === billing && provider.id !== "claude")
      .map((provider) => <ProviderCard key={provider.id} provider={provider} onChanged={onChanged} />)}
  </>;
}

export function ProviderAccounts({ billing }: { billing: Billing }) {
  const { refreshInstances } = useStore();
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
  useEffect(() => { void load(); }, [load]);

  const changed = useCallback(async () => {
    await Promise.all([load(), Promise.resolve(refreshInstances()).catch(() => {})]);
  }, [load, refreshInstances]);

  return (
    <section className="flex flex-col gap-3" aria-labelledby={`provider-accounts-${billing}`}>
      <div>
        <h2 id={`provider-accounts-${billing}`} className="text-[16px] font-semibold text-ink">
          {t(`providerAccounts.${billing}Title`)}
        </h2>
        <p className="mt-1 max-w-lg text-[12.5px] leading-relaxed text-ink-secondary">
          {t(`providerAccounts.${billing}Intro`)}
        </p>
      </div>
      {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      {providers === null && !error && <Loader2 size={14} className="animate-spin text-ink-secondary" />}
      {providers && <ProviderAccountList providers={providers} billing={billing} onChanged={changed} />}
    </section>
  );
}
