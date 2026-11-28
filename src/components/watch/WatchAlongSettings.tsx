import { useEffect, useState } from "react";

import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { api } from "@/state/store";
import { Card, ManagedByOrganization, SettingRow, Switch } from "../SettingsPrimitives";

type SwitchId = "publicTranscript" | "allowAppClient" | "onDeviceSpeech";
type Layer = Partial<Record<SwitchId, boolean>>;

/** GET and PUT /api/watch-along/settings. */
export interface WatchAlongSettingsView {
  settings: Layer;
  effective: Record<SwitchId, boolean>;
  managed: Layer;
  remote: Layer;
  hipaa: boolean;
  access: { allowed: boolean; via: "organization" | "chibitek-account" | null };
}

const ROWS: Array<{ id: SwitchId; title: LocaleKey; subtitle: LocaleKey }> = [
  { id: "publicTranscript", title: "watch.settings.publicTranscript.title", subtitle: "watch.settings.publicTranscript.subtitle" },
  { id: "allowAppClient", title: "watch.settings.appClient.title", subtitle: "watch.settings.appClient.subtitle" },
  { id: "onDeviceSpeech", title: "watch.settings.onDevice.title", subtitle: "watch.settings.onDevice.subtitle" },
];

/** Why a row cannot be changed here, or null. MDM shows its own badge. */
export function rowNote(view: WatchAlongSettingsView, id: SwitchId, admin: boolean | null): LocaleKey | null {
  if (view.managed[id] !== undefined) return null;
  if (view.remote[id] === false) return "watch.settings.remoteOff";
  if (view.hipaa && id !== "onDeviceSpeech") return "watch.settings.hipaa";
  if (id === "allowAppClient" && !view.effective.publicTranscript) return "watch.settings.needsPage";
  if (admin === false) return "watch.settings.adminOnly";
  return null;
}

/** Settings > Watch-Along: where a session's transcript may come from. Seen
 * by everyone with access, changed by an Administrator, locked by MDM. */
export function WatchAlongSettings() {
  const admin = useOwnerOrAdmin();
  const [view, setView] = useState<WatchAlongSettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    api<WatchAlongSettingsView>("/api/watch-along/settings").then((value) => { if (alive) setView(value); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!view?.access.allowed) return null;

  const toggle = async (id: SwitchId) => {
    setError(null);
    try {
      setView(await api<WatchAlongSettingsView>("/api/watch-along/settings", { method: "PUT", body: JSON.stringify({ [id]: !view.effective[id] }) }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <Card title={t("settings.section.watchAlong")} subtitle={t("watch.settings.intro")}>
      {ROWS.map(({ id, title, subtitle }) => {
        const managed = view.managed[id] !== undefined;
        const note = rowNote(view, id, admin);
        const locked = managed || view.remote[id] === false || (view.hipaa && id !== "onDeviceSpeech") || (id === "allowAppClient" && !view.effective.publicTranscript);
        return (
          <SettingRow key={id} title={t(title)} subtitle={t(subtitle)} message={note ? <span className="text-ink-secondary">{t(note)}</span> : undefined}>
            <div className="flex items-center justify-end gap-2">
              {managed && <ManagedByOrganization />}
              <Switch checked={view.effective[id]} disabled={locked || admin !== true} aria-label={t(title)} onClick={() => void toggle(id)} />
            </div>
          </SettingRow>
        );
      })}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
    </Card>
  );
}
