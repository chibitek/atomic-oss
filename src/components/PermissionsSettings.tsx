// Settings > Permissions (docs/chibitek/permissions.md): one place for what
// bots may do without asking. App permissions opens each connected app's
// tool approvals (MCP servers); This computer decides host-control asks;
// Auto-review rules are the person's own Allow / Ask / Block rules. Every
// control saves to the server's permissions file and is enforced at the
// permission gate (server/permission-gate.ts), nothing here is cosmetic.
// Each bot's own approval level stays in that bot's Settings > Permissions.
import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { loadPermissions, NeedsDesktopError, savePermissions, type PermissionsPayload } from "@/lib/permissions-api";
import {
  LOCAL_EXECUTION_MODES,
  type LocalExecutionMode,
  type PermissionSettings,
} from "../../shared/permission-settings";
import { AutoReviewRules } from "./AutoReviewRules";

const CARD = "rounded-2xl border border-hairline/40 bg-card px-5 py-4";
const HEADING = "px-1 pt-2 text-[13px] font-medium text-ink-secondary";
const FIELD = "rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink focus:border-hairline focus:outline-none disabled:opacity-50";

const localLabel = (mode: LocalExecutionMode) => t(("permissions.computer.option." + mode) as LocaleKey);
const localHelp = (mode: LocalExecutionMode) => t(("permissions.computer.help." + mode) as LocaleKey);

export function PermissionsSettings({ onOpenApps }: { onOpenApps: () => void }) {
  const [payload, setPayload] = useState<PermissionsPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    loadPermissions().then((loaded) => { if (live) setPayload(loaded); }, (cause: unknown) => {
      if (live) setError(cause instanceof Error ? cause.message : String(cause));
    });
    return () => { live = false; };
  }, []);

  const apply = async (next: PermissionSettings) => {
    if (!payload || busy) return;
    setBusy(true);
    setError(null);
    try {
      const saved = await savePermissions(payload.settings, next);
      setPayload({ ...payload, settings: saved, loadError: null });
    } catch (cause) {
      setError(cause instanceof NeedsDesktopError ? t("permissions.needsDesktop") : cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const settings = payload?.settings;
  return (
    <div className="flex flex-col gap-3" data-settings-permissions>
      <div className={CARD + " flex items-center justify-between gap-4"}>
        <div className="min-w-0">
          <div className="text-[15px] font-medium text-ink">{t("permissions.app.title")}</div>
          <div className="mt-0.5 text-[13px] leading-relaxed text-ink-secondary">{t("permissions.app.subtitle")}</div>
        </div>
        <button type="button" onClick={onOpenApps}
          className="shrink-0 rounded-full bg-control px-4 py-2 text-[13px] font-medium text-ink transition-colors hover:brightness-110">
          {t("permissions.app.open")}
        </button>
      </div>

      {error && <p role="alert" className="rounded-xl bg-red-500/10 px-4 py-3 text-[13px] text-red-600 dark:text-red-400">{error}</p>}
      {payload?.loadError && <p role="status" className="rounded-xl bg-amber-500/10 px-4 py-3 text-[13px] text-amber-700 dark:text-amber-300">{t("permissions.loadError", { error: payload.loadError })}</p>}

      <div className={HEADING}>{t("permissions.computer.heading")}</div>
      <div className={CARD}>
        <div className="flex items-center justify-between gap-4">
          <label htmlFor="permissions-local-execution" className="text-[15px] text-ink">{t("permissions.computer.title")}</label>
          <select id="permissions-local-execution" className={FIELD} disabled={!settings || busy}
            value={settings?.localExecution ?? "approval-level"}
            onChange={(event) => settings && void apply({ ...settings, localExecution: event.target.value as LocalExecutionMode })}>
            {LOCAL_EXECUTION_MODES.map((mode) => <option key={mode} value={mode}>{localLabel(mode)}</option>)}
          </select>
        </div>
        {settings && <p className="mt-2 text-[12.5px] leading-relaxed text-ink-secondary">{localHelp(settings.localExecution)}</p>}
      </div>

      <div className={HEADING}>{t("permissions.rules.heading")}</div>
      <div className={CARD}>
        <p className="mb-3 text-[13px] leading-relaxed text-ink-secondary">{t("permissions.rules.subtitle")}</p>
        {settings
          ? <AutoReviewRules rules={settings.rules} busy={busy} onChange={(rules) => void apply({ ...settings, rules })} />
          : <p className="text-[13px] text-ink-secondary">{t("permissions.loading")}</p>}
      </div>
      {payload && !payload.desktopConfirmation && settings && (
        <p className="px-1 text-[12px] leading-relaxed text-ink-secondary">{t("permissions.needsDesktop")}</p>
      )}
    </div>
  );
}
