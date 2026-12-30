import { PAW_SYNC_SUPPORTED, PawSyncNote } from "@/editions/current";
// Settings > General > PAW (Personal AI Workspace). Atomic creates and keeps
// ~/workspace/PAW itself, so this card only shows where it is and how it is
// doing, and lets the person edit their about-me. There is no folder picker
// and no "build it yourself" step. A legacy ~/workspace/ICM folder is still
// read and is mentioned here when found.
import { useCallback, useEffect, useState } from "react";
import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card } from "./SettingsPrimitives";

export interface PawStatusView {
  enabled: boolean;
  root: string;
  exists: boolean;
  organization: string;
  interviewed: boolean;
  departments: { id: string; name: string; joined: boolean }[];
  layers: { org: number; departments: number; me: number };
  lastSync: { at: number; ok: boolean; message: string; source: string } | null;
  syncSource: string;
  stale: number;
  pendingChanges: number;
  filedChanges: number;
  aboutMe: string;
}

/** The status lines, pure so they are tested without a server. */
export function pawStatusLines(status: PawStatusView, now = Date.now()): { label: string; value: string }[] {
  const joined = status.departments.filter((department) => department.joined).map((department) => department.name);
  const synced = status.lastSync
    ? `${status.lastSync.ok ? t("settings.paw.syncedAgo", { when: agoText(now - status.lastSync.at) }) : status.lastSync.message}`
    : t("settings.paw.neverSynced");
  return [
    { label: t("settings.paw.location"), value: status.root },
    { label: t("settings.paw.organization"), value: status.organization || t("settings.paw.notSet") },
    { label: t("settings.paw.departments"), value: joined.length ? joined.join(", ") : t("settings.paw.notSet") },
    { label: t("settings.paw.layers"), value: t("settings.paw.layerCounts", { org: status.layers.org, departments: status.layers.departments, me: status.layers.me }) },
    { label: t("settings.paw.lastSynced"), value: synced },
    ...(status.stale ? [{ label: t("settings.paw.toReview"), value: t("settings.paw.staleCount", { count: status.stale }) }] : []),
    ...(status.pendingChanges || status.filedChanges
      ? [{ label: t("settings.paw.changes"), value: t("settings.paw.changeCounts", { waiting: status.pendingChanges, filed: status.filedChanges }) }]
      : []),
  ];
}

function agoText(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return t("settings.paw.justNow");
  if (minutes < 60) return t("settings.paw.minutes", { count: minutes });
  return t("settings.paw.hours", { count: Math.round(minutes / 60) });
}

export function PawSettings() {
  const { state } = useStore();
  const icm = state.config?.icm;
  const [status, setStatus] = useState<PawStatusView | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"" | "save" | "sync">("");

  const load = useCallback(async () => {
    try {
      setStatus(await api<PawStatusView>("/api/paw"));
      setError("");
    } catch {
      setError(t("settings.paw.loadError"));
    }
  }, []);
  useEffect(() => { void load(); }, [load, state.config?.paw?.exists, state.config?.paw?.interviewed]);

  const saveAboutMe = async () => {
    setBusy("save");
    try {
      setStatus(await api<PawStatusView>("/api/paw/about-me", { method: "PUT", body: JSON.stringify({ text: draft }), timeoutMs: 10_000 }));
      setEditing(false);
      setError("");
    } catch {
      setError(t("settings.paw.saveError"));
    } finally {
      setBusy("");
    }
  };

  const syncNow = async () => {
    setBusy("sync");
    try {
      const result = await api<{ status: PawStatusView }>("/api/paw/sync", { method: "POST", timeoutMs: 60_000 });
      setStatus((current) => ({ ...result.status, aboutMe: current?.aboutMe ?? "" }));
    } catch {
      setError(t("settings.paw.syncError"));
    } finally {
      setBusy("");
    }
  };

  return (
    <Card title={t("settings.paw.title")} subtitle={t("settings.paw.subtitle")}>
      <div className="flex flex-col gap-3" data-testid="paw-settings">
        {status && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-[13px]">
            {pawStatusLines(status).map((line) => (
              <div key={line.label} className="contents">
                <dt className="text-ink-secondary">{line.label}</dt>
                <dd className="min-w-0 break-words text-ink">{line.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {status && !status.exists && <p role="status" className="text-[13px] text-ink-secondary">{t("settings.paw.creating")}</p>}
        {editing ? (
          <div className="flex flex-col gap-2">
            <label htmlFor="paw-about-me" className="text-[13px] font-medium text-ink">{t("settings.paw.aboutMe")}</label>
            <textarea id="paw-about-me" value={draft} rows={10} maxLength={24_000} onChange={(event) => setDraft(event.target.value)}
              className="min-h-[160px] w-full resize-y rounded-lg border border-hairline/40 bg-inset px-3 py-2 font-mono text-[13px] text-ink focus:border-hairline focus:outline-none" />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="ui-button" disabled={busy === "save"} onClick={() => void saveAboutMe()}>
                {busy === "save" ? t("settings.paw.saving") : t("settings.paw.save")}
              </button>
              <button type="button" className="ui-button" onClick={() => setEditing(false)}>{t("settings.paw.cancel")}</button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <button type="button" className="ui-button" disabled={!status} onClick={() => { setDraft(status?.aboutMe ?? ""); setEditing(true); }}>
              {t("settings.paw.editAboutMe")}
            </button>
            {PAW_SYNC_SUPPORTED && (<button type="button" className="ui-button" disabled={!status?.exists || busy === "sync"} onClick={() => void syncNow()}>
              {busy === "sync" ? t("settings.paw.syncing") : t("settings.paw.syncNow")}
            </button>)}
          </div>
        )}
        <PawSyncNote />
        {icm?.found && icm.path && <p className="text-[12px] leading-relaxed text-ink-secondary">{t("settings.paw.legacyIcm", { path: icm.path })}</p>}
        <details className="text-[12px] leading-relaxed text-ink-secondary">
          <summary className="cursor-pointer select-none hover:text-ink">{t("settings.paw.aboutTitle")}</summary>
          <p className="mt-1.5">{t("paw.about")}</p>
        </details>
        {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      </div>
    </Card>
  );
}
