import { useEffect, useRef, useState } from "react";
import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import type { StikiProvider, StikiSignInError, StikiSignInState } from "@/types/ogb";
import { Card } from "./SettingsPrimitives";

const ERROR_KEYS: Record<StikiSignInError, LocaleKey> = {
  unverifiedIdentity: "settings.stiki.error.unverifiedIdentity",
  membershipArchived: "settings.stiki.error.membershipArchived",
  notInvited: "settings.stiki.error.notInvited",
  expired: "settings.stiki.error.expired",
  cancelled: "settings.stiki.error.cancelled",
  sessionEnded: "settings.stiki.error.sessionEnded",
  network: "settings.stiki.error.network",
  storeUnavailable: "settings.stiki.error.storeUnavailable",
  failed: "settings.stiki.error.failed",
};

const buttonClass =
  "rounded-lg bg-control px-3 py-1.5 text-[13px] font-medium text-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50";

/** "Signed in as Mike Smith, Moveen Business Solutions". */
export function stikiSignedInLine(state: Pick<StikiSignInState, "name" | "orgName">): string {
  return t("settings.stiki.signedInAs", { name: state.name || "", org: state.orgName || t("settings.stiki.noCompany") });
}

export function StikiSignInView({
  state,
  busy,
  onSignIn,
  onCancel,
  onSignOut,
}: {
  state: StikiSignInState | null;
  busy: boolean;
  onSignIn: (provider: StikiProvider) => void;
  onCancel: () => void;
  onSignOut: () => void;
}) {
  const error = state?.error ? t(ERROR_KEYS[state.error] ?? ERROR_KEYS.failed) : "";
  let body: React.ReactNode;
  if (state?.status === "signedIn") {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[14px] text-ink">{stikiSignedInLine(state)}</span>
        <button type="button" onClick={onSignOut} disabled={busy} className={buttonClass}>{t("settings.stiki.signOut")}</button>
      </div>
    );
  } else if (state?.status === "waiting" || state?.status === "finishing") {
    body = (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="text-[13px] text-ink-secondary">
          {t(state.status === "waiting" ? "settings.stiki.waiting" : "settings.stiki.finishing")}
        </span>
        {state.status === "waiting" && (
          <button type="button" onClick={onCancel} disabled={busy} className={buttonClass}>{t("settings.stiki.cancel")}</button>
        )}
      </div>
    );
  } else {
    body = (
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => onSignIn("google")} disabled={busy || !state} className={buttonClass}>{t("settings.stiki.google")}</button>
        <button type="button" onClick={() => onSignIn("microsoft")} disabled={busy || !state} className={buttonClass}>{t("settings.stiki.microsoft")}</button>
      </div>
    );
  }
  return (
    <Card title={t("settings.stiki.title")} subtitle={t(state?.status === "signedIn" ? "settings.stiki.connected" : "settings.stiki.subtitle")}>
      {body}
      {error && <p role="alert" className="mt-3 text-[12px] text-danger">{error}</p>}
    </Card>
  );
}

/** Sign in with chieOS, on this computer's own desktop app only. */
export function StikiSignInSettings() {
  const bridge = window.ogb?.remoteClient?.active ? undefined : window.ogb?.stiki;
  const [state, setState] = useState<StikiSignInState | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);

  useEffect(() => {
    if (!bridge) return;
    let live = true;
    const unsubscribe = bridge.onState((next) => { if (live && next) setState(next); });
    void bridge.state().then((next) => { if (live) setState(next); }).catch(() => {});
    return () => { live = false; unsubscribe(); };
  }, [bridge]);

  if (!bridge) return null;
  const perform = async (action: () => Promise<StikiSignInState>) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      setState(await action());
    } catch {
      setState((current) => (current ? { ...current, error: "failed" } : current));
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  return (
    <StikiSignInView
      state={state}
      busy={busy}
      onSignIn={(provider) => void perform(() => bridge.signIn(provider))}
      onCancel={() => void perform(() => bridge.cancel())}
      onSignOut={() => void perform(() => bridge.signOut())}
    />
  );
}
