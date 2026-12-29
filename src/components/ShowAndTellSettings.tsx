// Settings > General > Dictation > Show and tell (docs/chibitek/show-and-tell.md). Nothing here where it cannot run.
import { useEffect, useState } from "react";
import { t } from "@/lib/i18n";
import type { ShowAndTellState } from "@/lib/show-and-tell";
import { Card, SettingRow, Switch } from "./SettingsPrimitives";

export function ShowAndTellSettings() {
  const bridge = typeof window !== "undefined" ? window.ogb?.pointAndAsk : undefined;
  const [state, setState] = useState<ShowAndTellState | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!bridge) return;
    let alive = true;
    const refresh = () => bridge.state().then((next) => { if (alive) setState(next); }).catch(() => {});
    void refresh();
    const off = bridge.onEvent((event) => { if (event.kind === "state") setState(event.state); });
    // permissions change in System Settings, which tells nobody: look again
    const timer = window.setInterval(refresh, 4_000);
    return () => { alive = false; off(); window.clearInterval(timer); };
  }, [bridge]);
  if (!bridge || !state || state.support === "platform" || state.support === "remote") return null;

  const change = async (patch: Parameters<typeof bridge.set>[0]) => {
    setError(null);
    try {
      setState(await bridge.set(patch));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const status = state.support === "not-built" ? t("showAndTell.status.notBuilt")
    : state.hipaa ? t("showAndTell.status.hipaa")
      : !state.enabled ? t("showAndTell.status.off")
        : !state.accessibility ? t("showAndTell.status.needsAccess") : t("showAndTell.status.ready");
  const barStatus = state.hipaa ? t("showAndTell.status.hipaa")
    : !state.bar ? t("showAndTell.status.off")
      : !state.accessibility ? t("showAndTell.status.needsAccess") : t("showAndTell.bar.ready");
  const permission = (kind: "accessibility" | "screen" | "microphone", granted: boolean) => (
    <SettingRow title={t(`showAndTell.permission.${kind}`)} subtitle={t(`showAndTell.permission.${kind}Why`)}
      message={<span className={granted ? "text-success" : "text-ink-secondary"}>{t(granted ? "dictation.permission.granted" : "showAndTell.permission.needed")}</span>}>
      {!granted && <button type="button" className="ui-button" onClick={() => void bridge.requestPermission(kind).catch(() => {})}>{t("dictation.permission.allow")}</button>}
    </SettingRow>
  );
  return (
    <Card title={t("showAndTell.title")} subtitle={t("showAndTell.subtitle")}>
      <SettingRow title={t("showAndTell.enable")} subtitle={t("showAndTell.enableWhy")}
        message={<p role="status" className={state.enabled && (state.hipaa || !state.accessibility) ? "text-danger" : "text-ink-secondary"}>{status}</p>}>
        <Switch checked={state.enabled} disabled={state.support !== "ok" || (state.hipaa && !state.enabled)} aria-label={t("showAndTell.enable")} onClick={() => void change({ enabled: !state.enabled })} />
      </SettingRow>
      <SettingRow title={t("showAndTell.bar.enable")} subtitle={t("showAndTell.bar.enableWhy")}
        message={<p role="status" className={state.bar && (state.hipaa || !state.accessibility) ? "text-danger" : "text-ink-secondary"}>{barStatus}</p>}>
        <Switch checked={state.bar} disabled={state.support !== "ok" || (state.hipaa && !state.bar)} aria-label={t("showAndTell.bar.enable")} onClick={() => void change({ bar: !state.bar })} />
      </SettingRow>
      {state.bar && state.hiddenSites.length > 0 && (
        <SettingRow title={t("showAndTell.bar.hiddenSites")} subtitle={t("showAndTell.bar.hiddenSitesWhy")}>
          <ul className="flex flex-col items-end gap-1">
            {state.hiddenSites.map((site) => (
              <li key={site} className="flex items-center gap-2">
                <span className="break-all">{site}</span>
                <button type="button" className="ui-button" aria-label={t("showAndTell.bar.showAgain", { site })}
                  onClick={() => void change({ hiddenSites: state.hiddenSites.filter((each) => each !== site) })}>{t("showAndTell.popup.remove")}</button>
              </li>
            ))}
          </ul>
        </SettingRow>
      )}
      {(state.enabled || state.bar) && !state.hipaa && (
        <>
          {permission("accessibility", state.accessibility)}
          {permission("screen", state.screenRecording)}
        </>
      )}
      {state.enabled && !state.hipaa && (
        <>
          <SettingRow title={t("showAndTell.listen")} subtitle={t("showAndTell.listenWhy")}>
            <Switch checked={state.listen} aria-label={t("showAndTell.listen")} onClick={() => void change({ listen: !state.listen })} />
          </SettingRow>
          {state.listen && state.microphone !== null && permission("microphone", state.microphone)}
        </>
      )}
      {error && <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p>}
    </Card>
  );
}
