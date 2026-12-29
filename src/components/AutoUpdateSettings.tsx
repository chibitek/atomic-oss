import { useState } from "react";
import { t } from "@/lib/i18n";
import { SettingRow, Switch } from "./SettingsPrimitives";

/** One approval, in the app, so a copy owned by root (the PKG install) can
 * replace itself: without it macOS opens a password dialog in the middle of an
 * update that nobody is there to answer (electron/update-privileges.mjs). */
export function AllowUpdatesRow({ message }: { message?: string }) {
  const [working, setWorking] = useState(false);
  return (
    <SettingRow
      title={t("settings.updates.allow.title")}
      subtitle={t("settings.updates.allow.subtitle")}
      message={message ? <p role="alert" className="text-danger">{message}</p> : null}
    >
      <button
        className="ui-button"
        disabled={working}
        onClick={() => {
          setWorking(true);
          void window.ogb?.updater?.allowUpdates?.().finally(() => setWorking(false));
        }}
      >
        {working ? t("settings.updates.allow.working") : t("settings.updates.allow.button")}
      </button>
    </SettingRow>
  );
}

/** On unless the person turns it off: hourly checks download what they find
 * and the update installs the next time Atomic quits (electron/updater.mjs). */
export function AutoUpdateRow({ enabled, handOff, needsApproval = false, approvalMessage }: { enabled: boolean; handOff: boolean; needsApproval?: boolean; approvalMessage?: string }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const toggle = () => {
    setSaving(true);
    setError("");
    window.ogb?.updater?.setAutoUpdate?.(!enabled)
      .catch(() => setError(t("settings.updates.auto.failed")))
      .finally(() => setSaving(false));
  };
  return (
    <>
    {needsApproval && window.ogb?.updater?.allowUpdates && <AllowUpdatesRow message={approvalMessage} />}
    <SettingRow
      title={t("settings.updates.auto.title")}
      subtitle={t(handOff ? "settings.updates.auto.subtitleHandoff" : "settings.updates.auto.subtitle")}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch checked={enabled} disabled={saving} aria-label={t("settings.updates.auto.title")} onClick={toggle} />
    </SettingRow>
    </>
  );
}
