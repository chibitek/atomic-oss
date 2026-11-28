// Settings → AI & accounts → Local models: one opt-in switch that asks Ollama
// on this Mac to use less memory for long chats (electron/ollama-memory.mjs
// does the work). Hidden in the browser, on a remote server's page and off
// macOS, where the bridge is absent or reports it unsupported.
import { useEffect, useState } from "react";
import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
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
