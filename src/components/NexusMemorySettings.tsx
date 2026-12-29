// Settings > Memory: Atomic writes every session outcome, handoff, document
// and media file back to the person's Nexus (server/nexus-memory). Here the
// person sees what is saved, what is waiting to send, and can forget items.
// An organization can lock Always save to Nexus on (NexusMemory MDM key).
import { useCallback, useEffect, useState } from "react";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { Card, ManagedByOrganization, SettingRow, Switch } from "./SettingsPrimitives";

interface MemoryStatus {
  alwaysSave: boolean;
  saveMedia: boolean;
  mediaMaxMb: number;
  readBack: boolean;
  locked: boolean;
  hipaa: boolean;
  connected: boolean;
  pending: number;
  failed: number;
  lastSentAt: number | null;
  lastError: string | null;
  /** Files still to upload and the last problem uploading one. Kept apart
   * from `lastError`: a slow or stuck file is not Nexus being unavailable. */
  uploads?: { waiting: number; lastError: string | null };
}

interface ItemSource { surface?: string | null; bot?: string | null; at?: string | null; scope?: string }
interface MemoryRow { id: string; title?: string; content?: string; created_at?: string; source?: ItemSource }
interface FileRow { id: string; filename?: string; kind?: string; size_bytes?: number; created_at?: string; source?: ItemSource }

const MEDIA_SIZES = [5, 10, 25];

function when(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString();
}

function origin(source: ItemSource | undefined): string {
  return [source?.surface, source?.bot, source?.scope === "personal" ? t("settings.memory.personalTag") : ""].filter(Boolean).join(" · ");
}

export function NexusMemorySettings() {
  const [status, setStatus] = useState<MemoryStatus | null>(null);
  const [items, setItems] = useState<{ memories: MemoryRow[]; files: FileRow[] } | null>(null);
  const [itemsError, setItemsError] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setError("");
    try {
      setStatus(await api<MemoryStatus>("/api/nexus-memory"));
    } catch {
      setError(t("settings.memory.error"));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const save = async (patch: Partial<Pick<MemoryStatus, "alwaysSave" | "saveMedia" | "mediaMaxMb" | "readBack">>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      setStatus(await api<MemoryStatus>("/api/nexus-memory/settings", { method: "PUT", body: JSON.stringify(patch) }));
    } catch {
      setError(t("settings.memory.error"));
    } finally {
      setBusy(false);
    }
  };

  const showItems = async () => {
    setItemsError("");
    try {
      setItems(await api<{ memories: MemoryRow[]; files: FileRow[] }>("/api/nexus-memory/items?scope=all"));
    } catch {
      setItemsError(t("settings.memory.itemsError"));
    }
  };

  const forget = async (kind: "memory" | "file", id: string) => {
    if (!window.confirm(t("settings.memory.forgetConfirm"))) return;
    try {
      await api(`/api/nexus-memory/items/${kind}/${id}`, { method: "DELETE" });
      setItems((current) => current && {
        memories: kind === "memory" ? current.memories.filter((row) => row.id !== id) : current.memories,
        files: kind === "file" ? current.files.filter((row) => row.id !== id) : current.files,
      });
    } catch {
      setItemsError(t("settings.memory.itemsError"));
    }
  };

  const sendNow = async () => {
    setBusy(true);
    try {
      setStatus(await api<MemoryStatus>("/api/nexus-memory/flush", { method: "POST" }));
    } catch {
      setError(t("settings.memory.error"));
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    if (!error) return <p role="status" className="text-[13px] text-ink-secondary">{t("settings.memory.loading")}</p>;
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="alert" className="text-[12px] text-danger">{error}</p>
        <button type="button" className="ui-button" onClick={() => void load()}>{t("settings.memory.retry")}</button>
      </div>
    );
  }

  return (
    <>
      <Card title={t("settings.memory.title")} subtitle={t("settings.memory.subtitle")}>
        <SettingRow title={t("settings.memory.alwaysSave")} subtitle={t("settings.memory.alwaysSaveHelp")}>
          <div className="flex items-center gap-2">
            {status.locked && <ManagedByOrganization />}
            <Switch checked={status.alwaysSave} disabled={busy || status.locked} aria-label={t("settings.memory.alwaysSave")}
              onClick={() => void save({ alwaysSave: !status.alwaysSave })} />
          </div>
        </SettingRow>
        <SettingRow title={t("settings.memory.saveMedia")} subtitle={t("settings.memory.saveMediaHelp")}>
          <Switch checked={status.saveMedia} disabled={busy || !status.alwaysSave} aria-label={t("settings.memory.saveMedia")}
            onClick={() => void save({ saveMedia: !status.saveMedia })} />
        </SettingRow>
        <SettingRow title={t("settings.memory.mediaMax")} subtitle={t("settings.memory.mediaMaxHelp")}>
          <select aria-label={t("settings.memory.mediaMax")} value={status.mediaMaxMb} disabled={busy || !status.saveMedia || !status.alwaysSave}
            onChange={(event) => void save({ mediaMaxMb: Number(event.target.value) })}
            className="rounded-lg border border-hairline/40 bg-inset px-2 py-1 text-[13px] text-ink">
            {MEDIA_SIZES.map((mb) => <option key={mb} value={mb}>{t("settings.memory.mb", { mb })}</option>)}
          </select>
        </SettingRow>
        <SettingRow title={t("settings.memory.readBack")} subtitle={t("settings.memory.readBackHelp")}>
          <Switch checked={status.readBack} disabled={busy} aria-label={t("settings.memory.readBack")}
            onClick={() => void save({ readBack: !status.readBack })} />
        </SettingRow>
        {status.hipaa && <p className="text-[12.5px] leading-relaxed text-ink-secondary">{t("settings.memory.hipaa")}</p>}
        <p className="text-[12.5px] leading-relaxed text-ink-secondary">{t("settings.memory.rules")}</p>
        <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-ink-secondary">
          <span>
            {!status.connected
              ? t("settings.memory.notConnected")
              : status.pending
                ? t("settings.memory.pending", { count: status.pending })
                : t("settings.memory.allSent")}
          </span>
          {status.connected && (status.uploads?.waiting ?? 0) > 0 && <span>{t("settings.memory.uploadsWaiting", { count: status.uploads?.waiting ?? 0 })}</span>}
          {status.lastSentAt && <span>{t("settings.memory.lastSent", { when: new Date(status.lastSentAt).toLocaleString() })}</span>}
          {status.pending > 0 && status.connected && (
            <button type="button" className="ui-button" disabled={busy} onClick={() => void sendNow()}>{t("settings.memory.sendNow")}</button>
          )}
        </div>
        {status.lastError && <p className="text-[12px] text-ink-secondary">{t("settings.memory.lastError", { error: status.lastError })}</p>}
        {status.uploads?.lastError && <p className="text-[12px] text-ink-secondary">{t("settings.memory.uploadProblem", { error: status.uploads.lastError })}</p>}
        {error && <p role="alert" className="text-[12px] text-danger">{error}</p>}
      </Card>

      <Card title={t("settings.memory.itemsTitle")} subtitle={t("settings.memory.itemsSubtitle")}>
        {!items && (
          <button type="button" className="ui-button self-start" disabled={!status.connected} onClick={() => void showItems()}>
            {t("settings.memory.showItems")}
          </button>
        )}
        {itemsError && <p role="alert" className="text-[12px] text-danger">{itemsError}</p>}
        {items && items.memories.length === 0 && items.files.length === 0 && (
          <p className="text-[13px] text-ink-secondary">{t("settings.memory.empty")}</p>
        )}
        {items && (
          <ul className="flex flex-col gap-2" aria-label={t("settings.memory.itemsTitle")}>
            {items.memories.map((row) => (
              <li key={`m-${row.id}`} className="flex items-start justify-between gap-3 rounded-lg bg-inset px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] text-ink">{row.title || t("settings.memory.untitled")}</div>
                  <div className="text-[12px] text-ink-secondary">{[when(row.source?.at ?? row.created_at), origin(row.source)].filter(Boolean).join(" · ")}</div>
                </div>
                <button type="button" className="ui-button shrink-0" onClick={() => void forget("memory", row.id)}>{t("settings.memory.forget")}</button>
              </li>
            ))}
            {items.files.map((row) => (
              <li key={`f-${row.id}`} className="flex items-start justify-between gap-3 rounded-lg bg-inset px-3 py-2">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] text-ink">{row.filename}</div>
                  <div className="text-[12px] text-ink-secondary">{[row.kind, when(row.source?.at ?? row.created_at), origin(row.source)].filter(Boolean).join(" · ")}</div>
                </div>
                <button type="button" className="ui-button shrink-0" onClick={() => void forget("file", row.id)}>{t("settings.memory.forget")}</button>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
