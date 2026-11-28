import { useState } from "react";
import { t } from "@/lib/i18n";
import { SettingRow, Switch } from "./SettingsPrimitives";

/** On unless the person turns it off: hourly checks download what they find
 * and the update installs the next time Atomic quits (electron/updater.mjs). */
export function AutoUpdateRow({ enabled, handOff }: { enabled: boolean; handOff: boolean }) {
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
    <SettingRow
      title={t("settings.updates.auto.title")}
      subtitle={t(handOff ? "settings.updates.auto.subtitleHandoff" : "settings.updates.auto.subtitle")}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch checked={enabled} disabled={saving} aria-label={t("settings.updates.auto.title")} onClick={toggle} />
    </SettingRow>
  );
}
