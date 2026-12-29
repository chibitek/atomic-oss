// Settings → AI & accounts → Local models: one opt-in switch that asks Ollama
// on this Mac to use less memory for long chats (electron/ollama-memory.mjs
// does the work). Hidden in the browser, on a remote server's page and off
// macOS, where the bridge is absent or reports it unsupported. Below it, the
// switch for a computer that also runs other services: Atomic then lets local
// models use half of its memory, not 60% (server/local-model-settings.ts).
import { useEffect, useState } from "react";
import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { SettingRow, Switch } from "./SettingsPrimitives";

/** Pure: the one line under the switch that says where things stand. */
export function ollamaMemoryStatusKey(state: DesktopOllamaMemory): LocaleKey {
  if (!state.enabled) return "settings.localModels.memory.statusOff";
  if (state.custom) return "settings.localModels.memory.statusCustom";
  if (!state.applied) return "settings.localModels.memory.statusFailed";
  return "settings.localModels.memory.statusOn";
}

export function LocalModelMemoryRow() {
  const bridge = typeof window !== "undefined" ? window.ogb?.ollamaMemory : undefined;
  const [state, setState] = useState<DesktopOllamaMemory | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    bridge.state().then((next) => { if (!cancelled) setState(next); }).catch(() => {});
    return () => { cancelled = true; };
  }, [bridge]);
  if (!bridge || !state?.supported) return null;
  const statusKey = ollamaMemoryStatusKey(state);
  return (
    <div className="mt-4 border-t border-hairline/30 pt-1">
      <SettingRow
        title={t("settings.localModels.memory.title")}
        subtitle={t("settings.localModels.memory.subtitle")}
        message={<span className={statusKey === "settings.localModels.memory.statusFailed" ? "text-danger" : "text-ink-secondary"}>{t(statusKey)}</span>}
      >
        <Switch
          checked={state.enabled}
          disabled={busy}
          aria-label={t("settings.localModels.memory.title")}
          onClick={() => {
            setBusy(true);
            bridge.set(!state.enabled).then(setState).catch(() => {}).finally(() => setBusy(false));
          }}
          className="disabled:cursor-wait disabled:opacity-50"
        />
      </SettingRow>
    </div>
  );
}

export function LocalModelServicesRow({ initial }: { initial: boolean }) {
  const [on, setOn] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const toggle = () => {
    setBusy(true);
    setFailed(false);
    api<{ runsOtherServices: boolean }>("/api/local-models/settings", { method: "PUT", body: JSON.stringify({ runsOtherServices: !on }) })
      .then((saved) => setOn(saved.runsOtherServices))
      .catch(() => setFailed(true))
      .finally(() => setBusy(false));
  };
  return (
    <div className="mt-4 border-t border-hairline/30 pt-1">
      <SettingRow
        title={t("settings.localModels.services.title")}
        subtitle={t("settings.localModels.services.subtitle")}
        message={failed ? <span className="text-danger">{t("settings.localModels.services.failed")}</span> : undefined}
      >
        <Switch
          checked={on}
          disabled={busy}
          aria-label={t("settings.localModels.services.title")}
          onClick={toggle}
          className="disabled:cursor-wait disabled:opacity-50"
        />
      </SettingRow>
    </div>
  );
}

/** Both rows under the installed models; the second waits for the listing. */
export function LocalModelSettingsRows({ runsOtherServices }: { runsOtherServices: boolean | undefined }) {
  return (
    <>
      <LocalModelMemoryRow />
      {runsOtherServices !== undefined && <LocalModelServicesRow initial={runsOtherServices} />}
    </>
  );
}
