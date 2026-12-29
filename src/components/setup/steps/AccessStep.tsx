import { useEffect, useState } from "react";
import { api, useStore, type Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { saveSetupAccess, type SetupAccess } from "@/lib/setup-access";
import { primaryButton } from "../parts";
import type { NewBotDefaults } from "../../../../shared/new-bot-defaults";

export function AccessStep({ chibi, onSaved }: { chibi: Bot | null; onSaved: (saved: boolean) => void }) {
  const { state, dispatch } = useStore();
  const [mode, setMode] = useState<SetupAccess>("auto");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const fullAvailable = state.config?.godMode?.available !== false && !window.ogb?.remoteClient?.active && Boolean(window.ogb?.approvals?.setGodMode);
  useEffect(() => {
    let active = true;
    void api<{ defaults: NewBotDefaults }>("/api/bot-defaults").then(({ defaults }) => {
      if (!active) return;
      const choice = defaults.profile.approvalMode;
      setMode(state.config?.godMode?.enabled ? "full" : choice === "ask" || choice === "auto" ? choice : "auto");
      if (state.config?.godMode?.enabled) { setSaved(true); onSaved(true); }
      setLoading(false);
    }).catch(cause => { if (active) { setError(String(cause)); setLoading(false); } });
    return () => { active = false; };
  }, [state.config?.godMode?.enabled, fullAvailable]);

  const save = async () => {
    if (saving) return;
    setSaving(true); setError("");
    try {
      const config = await saveSetupAccess(mode, chibi);
      if (!config) return;
      dispatch({ type: "configStatus", config });
      setSaved(true); onSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.godMode.error"));
      // A failed later write may follow a successful grant change.
      void api("/api/config").then(config => dispatch({ type: "configStatus", config })).catch(() => {});
    } finally { setSaving(false); }
  };

  return <section aria-busy={saving}>
    <p className="text-[14px] text-ink-secondary">{t("setup.access.intro")}</p>
    <fieldset disabled={saving || loading} className="mt-4 space-y-2">
      <legend className="sr-only">{t("setup.step.access")}</legend>
      {(["full", "auto", "ask"] as const).map(value => <label key={value} className="flex gap-3 rounded-xl border border-hairline/40 bg-card p-3.5">
        <input type="radio" name="setup-access" value={value} checked={mode === value}
          disabled={value === "full" && !fullAvailable}
          onChange={() => { setMode(value); setSaved(false); onSaved(false); }}
          aria-describedby={`setup-access-${value}`} className="mt-1 accent-accent" />
        <span><span className="text-[14px] font-semibold">{t(`setup.access.${value}`)}</span>
          <span id={`setup-access-${value}`} className="mt-1 block text-[13px] text-ink-secondary">{t(`setup.access.${value}Detail`)}</span></span>
      </label>)}
    </fieldset>
    {!fullAvailable && <p className="mt-2 text-[13px] text-ink-secondary">{t("settings.godMode.desktopOnly")}</p>}
    <p className="mt-3 text-[13px] text-ink-secondary">{t("setup.access.limits")}</p>
    <button type="button" onClick={() => void save()} disabled={saving || loading || saved || (mode === "full" && !fullAvailable)} className={`${primaryButton} mt-4`}>
      {t(saved ? "setup.access.saved" : "setup.access.save")}
    </button>
    {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
  </section>;
}
