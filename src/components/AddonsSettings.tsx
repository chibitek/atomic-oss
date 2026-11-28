// Settings → Add-ons: the vetted add-ons Atomic ships or installs
// (shared/addons.ts), each with one switch for the whole workspace. A bot's
// own On/Off lives in its settings (bot-settings/AddonsSection.tsx).
import { useState } from "react";
import { ExternalLink } from "lucide-react";

import { ADDONS, type AddonDefinition } from "../../shared/addons";
import { BOT_TIERS } from "../../shared/engine-tiers";
import { api, useStore, type ConfigStatus } from "@/state/store";
import { addonEnabled } from "@/lib/feature-flags";
import { t, tFromServer } from "@/lib/i18n";
import { tierLabel } from "./EngineTiersSection";
import { Switch } from "./SettingsPrimitives";
import { ThreatScanVerdict } from "./ThreatScanVerdict";

export const addonDescription = (addon: AddonDefinition) => tFromServer(`addons.${addon.id}.desc`, addon.description)!;
export const addonTiers = (addon: AddonDefinition) => addon.defaultTiers.map((tier) => tierLabel(tier)).join(", ");
/** The card's heading: the add-on's name, or what it does when that reads better. */
export const addonTitle = (addon: AddonDefinition) => addon.kind === "skill-scanner" ? t("addons.skillspector.title") : addon.name;

const linkClass = "inline-flex items-center gap-1 font-medium text-accent hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70";
const noteClass = "mt-2 text-[12px] leading-relaxed text-ink-secondary";

type AddonStatus = NonNullable<ConfigStatus["addons"]>[string];

/** What this machine says about the add-on, in plain words; null when there
 * is nothing to add. */
function localNote(addon: AddonDefinition, enabled: boolean, status: AddonStatus | undefined): { text: string; alert?: boolean } | null {
  if (addon.kind === "command-filter") {
    if (status?.available === false) return { text: t(status.unavailableReason === "platform" ? "addons.rtk.notOnWindows" : "addons.rtk.unavailable") };
    return { text: t("addons.rtk.approvals") };
  }
  if (addon.kind === "mcp-server") {
    const install = status?.install;
    if (install?.state === "installing") return { text: t("addons.reticle.installing", { version: addon.version }) };
    if (install?.state === "installed") return { text: t("addons.reticle.installed", { version: install.version ?? addon.version }) };
    if (install?.state === "failed" && install.threatScan?.verdict === "block") return { text: t("addons.reticle.blocked"), alert: true };
    if (install?.state === "failed") return { text: t("addons.reticle.failed", { error: install.error ?? "" }), alert: true };
    return { text: t("addons.reticle.install", { version: addon.version }) };
  }
  if (addon.kind === "skill-scanner") return { text: enabled ? t("addons.skillspector.pending") : t("addons.skillspector.off") };
  return null;
}

function AddonCard({ addon }: { addon: AddonDefinition }) {
  const { state, dispatch } = useStore();
  const enabled = addonEnabled(state.config, addon);
  const status = state.config?.addons?.[addon.id];
  const update = status?.update;
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const note = localNote(addon, enabled, status);
  const threatScan = status?.install?.threatScan;
  const blocked = status?.install?.state === "failed" && threatScan?.verdict === "block";

  // Install again despite the scan's block verdict, after reading it here.
  const installAnyway = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const config: ConfigStatus = await api(`/api/addons/${addon.id}/install`, {
        method: "POST",
        body: JSON.stringify({ overrideThreatScan: true }),
      });
      dispatch({ type: "configStatus", config });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const everyTier = BOT_TIERS.every((tier) => addon.defaultTiers.includes(tier));

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setFailed(false);
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ addons: { [addon.id]: !enabled } }),
      });
      dispatch({ type: "configStatus", config });
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-hairline/50 bg-card px-4 py-4 sm:px-5" data-addon={addon.id}>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{addonTitle(addon)}</div>
          <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">{addonDescription(addon)}</p>
          {addon.kind !== "skill-scanner" && (
            <p className="mt-1 text-[12px] leading-relaxed text-ink-secondary">
              {everyTier ? t("addons.appliesToAll") : t("addons.appliesTo", { tiers: addonTiers(addon) })}
            </p>
          )}
          <p className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-ink-secondary">
            {addon.upstream ? (
              <>
                <span>{t("addons.version", { version: addon.version, license: addon.license })}</span>
                <a href={`https://github.com/${addon.upstream}`} target="_blank" rel="noopener noreferrer" className={linkClass}>
                  {t("addons.source")}
                  <ExternalLink size={11} aria-hidden="true" />
                </a>
              </>
            ) : (
              <span>{t("addons.byChibitek", { version: addon.version })}</span>
            )}
          </p>
          {note && (
            <p className={note.alert ? "mt-2 text-[12px] leading-relaxed text-danger" : noteClass} role={note.alert ? "alert" : "status"}>
              {note.text}
            </p>
          )}
          {threatScan && <ThreatScanVerdict result={threatScan} compact={!blocked} />}
          {blocked && (
            <button
              type="button"
              disabled={saving}
              onClick={() => void installAnyway()}
              className="mt-2 rounded-lg bg-danger px-3 py-1.5 text-[12px] font-semibold text-white disabled:opacity-40"
            >
              {t("threatScan.installAnyway")}
            </button>
          )}
          {update && (
            <p className={noteClass} role="status">
              {t("addons.update", { name: addon.name, version: update.version })}{" "}
              <a href={update.url} target="_blank" rel="noopener noreferrer" className={linkClass}>
                {t("addons.updateNotes")}
                <ExternalLink size={11} aria-hidden="true" />
              </a>
            </p>
          )}
          {failed && <p role="alert" className="mt-1 text-[12px] text-danger">{t("addons.error")}</p>}
        </div>
        <Switch
          checked={enabled}
          aria-label={t("addons.aria", { name: addon.name })}
          disabled={saving}
          onClick={() => void toggle()}
          className="mt-0.5 shrink-0 disabled:cursor-wait disabled:opacity-50"
        />
      </div>
    </div>
  );
}

export function AddonsSettings() {
  const { dispatch } = useStore();
  return (
    <div className="flex min-w-0 flex-col gap-4 pb-2">
      <div>
        <h1 className="text-[22px] font-semibold tracking-tight text-ink">{t("settings.section.addons")}</h1>
        <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-ink-secondary">{t("addons.intro")}</p>
        <p className="mt-2 max-w-lg text-[13px] leading-relaxed text-ink-secondary">
          {t("addons.marketplaceNote")}{" "}
          <button type="button" onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "marketplace" })} className={linkClass}>
            {t("addons.marketplaceLink")}
          </button>
        </p>
      </div>
      {ADDONS.map((addon) => <AddonCard key={addon.id} addon={addon} />)}
    </div>
  );
}
