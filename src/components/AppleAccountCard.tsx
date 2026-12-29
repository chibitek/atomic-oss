// Settings → Accounts: the Apple account. On a Mac there is no sign-in: each
// family's Turn on asks macOS (the server runs the Apple data helper). Only
// calendar changes write, behind their own switch. It is Personal from the start, and sharing it is asked first.
import { useState } from "react";
import { Loader2 } from "lucide-react";

import { APPLE_ACCOUNT_ID, APPLE_FAMILIES, type AccountToolFamily, type AccountsProviderStatus, type ConnectedAccount } from "../../shared/oauth-providers";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";
import { ConfirmDialog } from "./ConfirmDialog";
import { AppleIdSignIn } from "./AppleIdSignIn";
import { AccountRow, FamilyList } from "./AccountsSettings";

export function AppleAccountCard({ provider, onChanged, personalIds, onPersonal }: {
  provider: AccountsProviderStatus;
  onChanged: () => Promise<void>;
  personalIds?: readonly string[];
  onPersonal?: (id: string, personal: boolean) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [removing, setRemoving] = useState<ConnectedAccount | null>(null);
  const [confirmShare, setConfirmShare] = useState(false);

  const run = async (request: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await request();
      await onChanged();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  const byAppleId = provider.signIn === "apple-id";
  const needsSignIn = byAppleId && provider.accounts.every((account) => account.status === "reauth");
  const signIn = (appleId: string, password: string) =>
    run(() => api("/api/accounts/apple/sign-in", { method: "POST", body: JSON.stringify({ appleId, password }), timeoutMs: 90_000 }));
  // A macOS prompt waits for the person, so the server may take minutes.
  const turnOn = (family: AccountToolFamily) =>
    void run(() => api("/api/accounts/apple/families", { method: "POST", body: JSON.stringify({ family }), timeoutMs: 310_000 }));
  const remove = () => {
    setRemoving(null);
    void run(() => api(`/api/accounts/${encodeURIComponent(APPLE_ACCOUNT_ID)}`, { method: "DELETE" }));
  };

  return (
    <Card title={t("accounts.apple.title")} subtitle={t(byAppleId ? "accounts.icloud.subtitle" : "accounts.apple.subtitle")}>
      <div className="flex flex-col gap-3">
        <p className="text-[12px] leading-relaxed text-ink-secondary">{t(byAppleId ? "accounts.icloud.intro" : "accounts.apple.intro")}</p>
        {provider.accounts.length > 0 ? (
          <div className="divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {provider.accounts.map((account) => (
              <AccountRow key={account.id} account={account} busy={busy} onReconnect={() => {}} onRemove={() => setRemoving(account)} onTurnOn={turnOn}
                personal={personalIds?.includes(account.id)}
                onPersonal={onPersonal && ((value) => (value ? onPersonal(account.id, true) : setConfirmShare(true)))} />
            ))}
          </div>
        ) : !byAppleId && (
          // Not added yet: every family is off, and the first Turn on adds it.
          <FamilyList account={{ id: APPLE_ACCOUNT_ID, provider: "apple", email: "", addedAt: 0, status: "ok", missing: [...APPLE_FAMILIES] }} busy={busy} onTurnOn={turnOn} />
        )}
        {needsSignIn && <AppleIdSignIn busy={busy} onSignIn={signIn} />}
        {busy && (
          <div role="status" className="flex items-center gap-3 rounded-lg bg-inset px-3 py-2.5 text-[12.5px] text-ink">
            <Loader2 size={14} className="animate-spin text-ink-secondary" />
            <span className="min-w-0 flex-1">{t(byAppleId ? "accounts.icloud.waiting" : "accounts.apple.waiting")}</span>
          </div>
        )}
        {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      </div>
      <ConfirmDialog open={removing !== null} title={t("accounts.removeTitle", { email: removing?.email ?? "" })} body={t("accounts.removeBody")}
        confirmLabel={t("accounts.remove")} tone="neutral" onCancel={() => setRemoving(null)} onConfirm={remove} />
      <ConfirmDialog open={confirmShare} title={t("accounts.apple.personalOffTitle")} body={t("accounts.apple.personalOffBody")}
        confirmLabel={t("accounts.apple.personalOff")} tone="neutral" onCancel={() => setConfirmShare(false)}
        onConfirm={() => { setConfirmShare(false); onPersonal?.(APPLE_ACCOUNT_ID, false); }} />
    </Card>
  );
}
