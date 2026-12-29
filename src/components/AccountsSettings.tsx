// Settings → Accounts: Google and Microsoft accounts Atomic signs in to
// itself. Connect opens the provider's sign-in page in the browser and polls
// the server until the one-time loopback callback finishes. Apple has its own
// card (AppleAccountCard.tsx): no sign-in, macOS asks for each family.
import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Plus } from "lucide-react";

import {
  incrementalFamilies,
  type AccountProviderId,
  type AccountConnectSession,
  type AccountToolFamily,
  type AccountsProviderStatus,
  type AccountsStatus,
  type ConnectedAccount,
} from "../../shared/oauth-providers";
import { api, useStore } from "@/state/store";
import { openExternalLink } from "@/lib/app-links";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { cn } from "@/lib/cn";
import { Card, Switch } from "./SettingsPrimitives";
import { usePersonalConnections } from "@/lib/personal-bot";
import { ConfirmDialog } from "./ConfirmDialog";
import { AppleAccountCard } from "./AppleAccountCard";

const POLL_MS = 2_000;

const PROVIDER_COPY: Record<AccountProviderId, { title: LocaleKey; subtitle: LocaleKey; badge: string; badgeClass: string }> = {
  google: { title: "accounts.google.title", subtitle: "accounts.google.subtitle", badge: "G", badgeClass: "bg-[#4285F4]" },
  microsoft: { title: "accounts.microsoft.title", subtitle: "accounts.microsoft.subtitle", badge: "M", badgeClass: "bg-[#0078D4]" },
  apple: { title: "accounts.apple.title", subtitle: "accounts.apple.subtitle", badge: "A", badgeClass: "bg-[#1d1d1f]" },
};

const FAMILY_LABEL: Record<AccountToolFamily, LocaleKey> = {
  gmail: "accounts.family.gmail",
  gmailSend: "accounts.family.gmailSend",
  calendar: "accounts.family.calendar",
  drive: "accounts.family.drive",
  outlook: "accounts.family.outlook",
  outlookCalendar: "accounts.family.outlookCalendar",
  onedrive: "accounts.family.onedrive",
  appleCalendar: "accounts.family.appleCalendar",
  appleCalendarWrite: "accounts.family.appleCalendarWrite",
  appleReminders: "accounts.family.appleReminders", appleRemindersWrite: "accounts.family.appleRemindersWrite",
  appleContacts: "accounts.family.appleContacts",
  icloudDrive: "accounts.family.icloudDrive",
};

/** What each Google family lets bots do, in plain words, shown before the
 * person turns it on (Google asks for each one on its own). */
const FAMILY_WHY: Partial<Record<AccountToolFamily, LocaleKey>> = {
  gmail: "accounts.why.gmail",
  gmailSend: "accounts.why.gmailSend",
  calendar: "accounts.why.calendar",
  drive: "accounts.why.drive",
  appleCalendar: "accounts.why.appleCalendar",
  appleCalendarWrite: "accounts.why.appleCalendarWrite",
  appleReminders: "accounts.why.appleReminders", appleRemindersWrite: "accounts.why.appleRemindersWrite",
  appleContacts: "accounts.why.appleContacts",
  icloudDrive: "accounts.why.icloudDrive",
};

/** One account's Google features: each is off until the person turns it on,
 * and turning one on opens Google's page asking for that permission alone. */
export function FamilyList({ account, busy, onTurnOn, onTurnOnAll }: {
  account: ConnectedAccount;
  busy: boolean;
  onTurnOn: (family: AccountToolFamily) => void;
  /** Turn on every feature still off with one Google page. */
  onTurnOnAll?: (families: AccountToolFamily[]) => void;
}) {
  const families = (account.families ?? account.families ?? incrementalFamilies(account.provider));
  if (!families.length) return null;
  const missing = new Set(account.missing ?? []);
  const off = families.filter((family) => missing.has(family));
  return (
    <>
    <ul className="mt-2 flex flex-col gap-1.5" data-account-families>
      {families.map((family) => {
        const on = !missing.has(family);
        const why = FAMILY_WHY[family];
        return (
          <li key={family} className="flex items-start gap-2 text-[11.5px] leading-relaxed">
            <div className="min-w-0 flex-1">
              <span className="text-ink">{t(FAMILY_LABEL[family])}</span>
              {why && <span className="text-ink-secondary"> · {t(why)}</span>}
            </div>
            {on ? (
              <span className="shrink-0 text-success">{t("accounts.familyOn")}</span>
            ) : (
              <button type="button" onClick={() => onTurnOn(family)} disabled={busy || account.status !== "ok"}
                className="shrink-0 text-accent hover:underline disabled:no-underline disabled:opacity-50" data-account-turn-on={family}>
                {t("accounts.turnOn")}
              </button>
            )}
          </li>
        );
      })}
    </ul>
    {onTurnOnAll && off.length > 1 && (
      <button type="button" onClick={() => onTurnOnAll(off)} disabled={busy || account.status !== "ok"}
        className="mt-2 text-[11.5px] text-accent hover:underline disabled:no-underline disabled:opacity-50" data-account-turn-on-all>
        {t("accounts.turnOnAll")}
      </button>
    )}
    </>
  );
}

/** The connected accounts, shared by Settings and a bot's Access section. */
export function useConnectedAccounts() {
  const [status, setStatus] = useState<AccountsStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    try {
      setStatus(await api<AccountsStatus>("/api/accounts", { timeoutMs: 30_000 }));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);
  useEffect(() => {
    void refresh();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);
  return { status, error, refresh };
}

export function ProviderBadge({ provider }: { provider: AccountProviderId }) {
  const copy = PROVIDER_COPY[provider];
  return (
    <span aria-hidden className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white", copy.badgeClass)}>
      {copy.badge}
    </span>
  );
}

export function AccountRow({ account, busy, onReconnect, onTurnOn, onTurnOnAll, onRemove, personal, onPersonal }: {
  account: ConnectedAccount;
  busy: boolean;
  onReconnect: () => void;
  /** Ask Google for one more family on this account. */
  onTurnOn: (family: AccountToolFamily) => void;
  onTurnOnAll?: (families: AccountToolFamily[]) => void;
  onRemove: () => void;
  /** Marked Personal (shared/personal-bot.ts): only the Private Bot may use it. */
  personal?: boolean;
  onPersonal?: (personal: boolean) => void;
}) {
  const connected = new Date(account.addedAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
  // Google: a family not turned on yet is normal, listed with Turn on.
  // Microsoft asks for everything at sign-in, so a gap means it was unticked.
  const incremental = incrementalFamilies(account.provider).length > 0;
  const unticked = incremental ? [] : (account.missing ?? []);
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <ProviderBadge provider={account.provider} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] text-ink">{account.email}</div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11.5px] text-ink-secondary">
          <span>{t("accounts.connectedOn", { date: connected })}</span>
          <span className={account.status === "ok" ? "text-success" : "text-warning"}>
            {account.status === "ok" ? t("accounts.status.ok") : t("accounts.status.reauth")}
          </span>
        </div>
        {unticked.length ? (
          <div className="mt-1 text-[11.5px] leading-relaxed text-warning">
            {t("accounts.missing", { services: unticked.map((family) => t(FAMILY_LABEL[family])).join(", ") })}
          </div>
        ) : null}
        {incremental && <FamilyList account={account} busy={busy} onTurnOn={onTurnOn} onTurnOnAll={onTurnOnAll} />}
      </div>
      <div className="flex shrink-0 items-center gap-2 text-[12px]">
        {onPersonal && (
          <label className="flex items-center gap-1.5 text-ink-secondary" title={t("owner.connectionHint")}>
            <span>{t("owner.personal")}</span>
            <Switch checked={Boolean(personal)} disabled={busy} aria-label={t("owner.connectionToggle", { name: account.email })} onClick={() => onPersonal(!personal)} />
          </label>
        )}
        {(account.status === "reauth" || unticked.length > 0) && (
          <button type="button" onClick={onReconnect} disabled={busy} className="text-ink-secondary hover:text-ink disabled:opacity-50">
            {t("accounts.signInAgain")}
          </button>
        )}
        <button type="button" onClick={onRemove} disabled={busy} className="text-danger hover:underline disabled:no-underline disabled:opacity-50">
          {t("accounts.remove")}
        </button>
      </div>
    </div>
  );
}

export function ProviderCard({ provider, storageReady, onChanged, personalIds, onPersonal, onGiveUp }: {
  provider: AccountsProviderStatus;
  /** Setup: offer "Continue without it" while waiting, and a plain message
   * with Continue when the provider refuses or the sign-in is abandoned. */
  onGiveUp?: () => void;
  storageReady: boolean;
  onChanged: () => Promise<void>;
  /** Accounts marked Personal, and how to change one (Settings only). */
  personalIds?: readonly string[];
  onPersonal?: (id: string, personal: boolean) => void;
}) {
  const copy = PROVIDER_COPY[provider.id];
  const [session, setSession] = useState<AccountConnectSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [removing, setRemoving] = useState<ConnectedAccount | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<number | null>(null);

  const stopPolling = () => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stopPolling, []);

  const poll = (id: string) => {
    stopPolling();
    timer.current = window.setInterval(() => {
      void api<AccountConnectSession>(`/api/accounts/connect/${id}`).then(async (next) => {
        if (next.state === "waiting" || next.state === "finishing") return;
        stopPolling();
        setSession(null);
        if (next.state === "connected") {
          setNotice(t("accounts.connected", { email: next.email ?? "" }));
          await onChanged();
        } else if (onGiveUp && next.state !== "cancelled") setError(t(provider.id === "microsoft" ? "setup.accounts.microsoftUnavailable" : "setup.accounts.googleUnavailable"));
        else if (next.state === "expired") setError(t("accounts.expired"));
        else if (next.state === "failed") setError(next.error ?? t("accounts.failed"));
      }).catch((cause: unknown) => {
        stopPolling();
        setSession(null);
        setError(cause instanceof Error ? cause.message : String(cause));
      });
    }, POLL_MS);
  };

  /** Sign in, or (with `more`) ask Google for more families on an account. */
  const connect = async (more?: { families?: AccountToolFamily[]; accountId: string }) => {
    if (starting || session) return;
    setStarting(true);
    setError(null);
    setNotice(null);
    try {
      const started = await api<AccountConnectSession>("/api/accounts/connect", { method: "POST", body: JSON.stringify({ provider: provider.id, ...more }) });
      setSession(started);
      poll(started.id);
      if (started.url) await openExternalLink(started.url);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setStarting(false);
    }
  };

  const cancel = async () => {
    const current = session;
    stopPolling();
    setSession(null);
    if (current) await api(`/api/accounts/connect/${current.id}`, { method: "DELETE" }).catch(() => {});
  };

  const remove = async () => {
    const account = removing;
    setRemoving(null);
    if (!account || busy) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/api/accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t(copy.title)} subtitle={t(copy.subtitle)}>
      <div className="flex flex-col gap-3">
        {!provider.configured ? (
          <div className="rounded-lg bg-inset px-3 py-2 text-[12.5px] text-ink-secondary">{t("accounts.notConfigured")}</div>
        ) : (
          <>
            {provider.accounts.length > 0 && (
              <div className="divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
                {provider.accounts.map((account) => (
                  <AccountRow key={account.id} account={account} busy={busy || Boolean(session)} onReconnect={() => void connect({ accountId: account.id })} onRemove={() => setRemoving(account)}
                    onTurnOn={(family) => void connect({ families: [family], accountId: account.id })}
                    onTurnOnAll={(families) => void connect({ families, accountId: account.id })}
                    personal={personalIds?.includes(account.id)} onPersonal={onPersonal && ((value) => onPersonal(account.id, value))} />
                ))}
              </div>
            )}
            {session ? (
              <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg bg-inset px-3 py-2.5 text-[12.5px] text-ink">
                <Loader2 size={14} className="animate-spin text-ink-secondary" />
                <span className="min-w-0 flex-1">{t("accounts.waiting", { provider: provider.label })}</span>
                {session.url && (
                  <button type="button" onClick={() => void openExternalLink(session.url!)} className="text-ink-secondary hover:text-ink">
                    {t("accounts.openAgain")}
                  </button>
                )}
                <button type="button" onClick={() => void cancel()} className="rounded-lg px-2 py-1 text-ink-secondary hover:bg-raised/50 hover:text-ink">
                  {t("common.cancel")}
                </button>
                {onGiveUp && (
                  <button type="button" onClick={() => { void cancel(); onGiveUp(); }} className="rounded-lg px-2 py-1 font-medium text-ink hover:bg-raised/50" data-account-continue-without>
                    {t("setup.google.continueWithout")}
                  </button>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void connect()}
                disabled={starting || busy || !storageReady}
                className="flex w-fit items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50"
              >
                {starting ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
                {provider.accounts.length ? t("accounts.connectAnother") : t("accounts.connect")}
              </button>
            )}
          </>
        )}
        {notice && <p role="status" className="text-[12px] text-success">{notice}</p>}
        {error && (onGiveUp ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-[12.5px] text-ink" data-account-unavailable>
            <span className="min-w-0 flex-1">{error}</span>
            <button type="button" onClick={onGiveUp} className="rounded-lg bg-accent px-3 py-1.5 text-[12.5px] font-medium text-white">{t("setup.continue")}</button>
          </div>
        ) : <p role="alert" className="text-[12px] text-danger">{error}</p>)}
      </div>
      <ConfirmDialog
        open={removing !== null}
        title={t("accounts.removeTitle", { email: removing?.email ?? "" })}
        body={t("accounts.removeBody")}
        confirmLabel={t("accounts.remove")}
        tone="neutral"
        onCancel={() => setRemoving(null)}
        onConfirm={() => void remove()}
      />
    </Card>
  );
}

/** This tab is data access; the AI subscriptions of the same companies
 * (Gemini, Copilot) are signed in to on the Subscriptions tab. */
export function NotTheAiNote() {
  const { dispatch } = useStore();
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-hairline/40 px-3 py-2 text-[12.5px] leading-relaxed text-ink-secondary" data-not-the-ai>
      <span className="min-w-0 flex-1 basis-60">{t("accounts.notTheAi")}</span>
      <button type="button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "engines" })}
        className="shrink-0 font-medium text-accent hover:underline">
        {t("accounts.openSubscriptions")}
      </button>
    </div>
  );
}

export function AccountsSettings() {
  const { status, error, refresh } = useConnectedAccounts();
  const personal = usePersonalConnections();
  const [ownerError, setOwnerError] = useState("");
  const setPersonal = (id: string, value: boolean) => {
    setOwnerError("");
    void personal.set("accounts", id, value).catch((cause) => setOwnerError(cause instanceof Error ? cause.message : String(cause)));
  };
  if (!status) {
    return error
      ? <p role="alert" className="text-[12.5px] text-danger">{error}</p>
      : <p className="text-[12.5px] text-ink-secondary">{t("accounts.loading")}</p>;
  }
  const storageReady = status.storage !== "unavailable";
  return (
    <>
      <p className="text-[13px] leading-relaxed text-ink-secondary">{t("accounts.intro")}</p>
      <NotTheAiNote />
      {!storageReady && (
        <div role="alert" className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[12.5px] text-warning">
          {t("accounts.storageUnavailable")}
        </div>
      )}
      <p className="text-[12px] leading-relaxed text-ink-secondary">{t("owner.connectionsIntro")}</p>
      {ownerError && <p role="alert" className="text-[12px] text-danger">{t("owner.failed", { error: ownerError })}</p>}
      {status.providers.map((provider) => provider.id === "apple"
        ? <AppleAccountCard key={provider.id} provider={provider} onChanged={refresh} personalIds={personal.connections.accounts} onPersonal={setPersonal} />
        : <ProviderCard key={provider.id} provider={provider} storageReady={storageReady} onChanged={refresh} personalIds={personal.connections.accounts} onPersonal={setPersonal} />)}
    </>
  );
}
