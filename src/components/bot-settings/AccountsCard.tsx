// Bot Settings → Access → Google and Microsoft accounts: which connected
// accounts this bot may use. With the default all-company-bots policy a
// company bot may use every connected account until an explicit allowlist
// restricts it; with botGrant=opt-in (and always for the Private Bot)
// nothing works until toggled on here. The switches show effective access,
// not just the stored list. See docs/chibitek/atomic-account-bot-grants.md.
import { Plus } from "lucide-react";

import { useStore, type Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { usePersonalConnections } from "@/lib/personal-bot";
import { Switch } from "../SettingsPrimitives";
import { ProviderBadge, useConnectedAccounts } from "../AccountsSettings";
import { DisabledReason, useReasonActions } from "./AccessSection";

/** The accounts a bot may effectively use out of the ones its Access card
 * lists: its explicit allowlist when set, every listed account under the
 * all-company-bots default, or none under opt-in. The Private Bot is always
 * opt-in among Personal accounts (shared/oauth-account-grants.ts). */
export function effectiveOnAccounts(bot: { accounts?: string[]; personal?: unknown }, listed: readonly string[], policy: "opt-in" | "all-company-bots"): Set<string> {
  const defaultAll = bot.personal !== true && policy === "all-company-bots";
  if (bot.accounts === undefined) return new Set(defaultAll ? listed : []);
  const allow = new Set(bot.accounts);
  return new Set(listed.filter((id) => allow.has(id)));
}

/** The allowlist to store after flipping one account on the card, or [] to
 * clear it: with everything on again the bot follows the workspace default
 * instead of freezing today's accounts as its list. */
export function accountsAfterToggle(on: ReadonlySet<string>, id: string, listedCount: number, defaultAll: boolean): string[] {
  const next = on.has(id) ? [...on].filter((existing) => existing !== id) : [...on, id];
  return defaultAll && next.length === listedCount ? [] : next;
}

export function AccountsCard({ bot, patch, canUse }: { bot: Bot; patch: (patch: { accounts: string[] }) => void; canUse: boolean }) {
  const { dispatch } = useStore();
  const actions = useReasonActions(bot);
  const { status, error, refresh } = useConnectedAccounts();
  // The Private Bot sees only accounts marked Personal; company bots never see those.
  const personal = usePersonalConnections().connections.accounts;
  const accounts = (status?.providers.flatMap((provider) => provider.accounts) ?? [])
    .filter((account) => personal.includes(account.id) === (bot.personal === true));
  // all-company-bots is the server default (server/config.ts).
  const policy = status?.botGrant ?? "all-company-bots";
  const defaultAll = bot.personal !== true && policy === "all-company-bots";
  const listed = accounts.map((account) => account.id);
  const on = effectiveOnAccounts(bot, listed, policy);
  /** Under all-company-bots the last account is not switchable here: an
   * empty allowlist is the same as none; Personal marks an account
   * off-limits to every company bot instead. */
  const staysOn = (id: string) => defaultAll && on.size === 1 && on.has(id);
  const toggle = (id: string) => {
    patch({ accounts: accountsAfterToggle(on, id, accounts.length, defaultAll) });
  };
  const openSettings = () => {
    dispatch({ type: "toggleSettings", open: false });
    dispatch({ type: "toggleAppSettings", open: true, section: "accounts" });
  };
  return (
    <div className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">{t("botAccess.accounts.title")}</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">
        {canUse ? t(defaultAll ? "botAccess.accounts.descriptionAll" : "botAccess.accounts.description") : t("botAccess.accounts.unsupported")}
      </div>
      {error && (
        <div role="alert" className="mt-3 text-[12px] text-danger">
          {error} <button type="button" onClick={() => void refresh()} className="underline">{t("connectors.action.retry")}</button>
        </div>
      )}
      {status && accounts.length === 0 && (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.accounts.empty")}</div>
      )}
      {accounts.length > 0 && (
        <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
          {accounts.map((account) => (
            <div key={account.id} className="flex items-center gap-3 px-3 py-2">
              <ProviderBadge provider={account.provider} />
              <div className="min-w-0 flex-1">
                <div className="truncate text-[12.5px] text-ink">{account.email}</div>
                {account.status === "reauth" && <div className="text-[11.5px] text-warning">{t("accounts.status.reauth")}</div>}
                {!canUse && !on.has(account.id) && (
                  <DisabledReason text={t("botAccess.reason.engineAccounts")} action={actions.changeEngine} />
                )}
                {staysOn(account.id) && <DisabledReason text={t("botAccess.accounts.staysOn")} action={{ label: t("botAccess.accounts.manage"), onClick: openSettings }} />}
              </div>
              <Switch
                checked={on.has(account.id)}
                disabled={(!canUse && !on.has(account.id)) || staysOn(account.id)}
                aria-label={t("botAccess.accounts.allow", { email: account.email })}
                onClick={() => toggle(account.id)}
                className="disabled:cursor-not-allowed"
              />
            </div>
          ))}
        </div>
      )}
      <button type="button" onClick={openSettings} className="mt-3 flex items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover">
        <Plus size={14} /> {t("botAccess.accounts.manage")}
      </button>
    </div>
  );
}
