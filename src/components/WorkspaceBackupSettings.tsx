import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Download, FolderOpen, Loader2, Upload } from "lucide-react";
import { WORKSPACE_RESTORE_PARTS, type WorkspaceBackupProgress, type WorkspaceBackupSummary, type WorkspaceRestorePart } from "../../shared/workspace-backup";
import { api } from "@/state/store";
import { t } from "@/lib/i18n";
import { applyWorkspaceClientState, collectWorkspaceClientState, WORKSPACE_RESTORE_MARKER } from "@/lib/workspace-backup-client";
import { Card } from "./SettingsPrimitives";

type LastRestore = { secretsIncluded: boolean; secrets: "applied" | "failed" | null; unresolvedPaths: string[]; checkouts: Array<{ path: string; remote: string }>; exclusions: string[] };
type BackupStatus = { busy: boolean; pendingRestore?: boolean; lastRestoreId?: string; safetyCopyPath?: string | null; progress?: WorkspaceBackupProgress | null; lastRestore?: LastRestore | null };
type SavedBackup = { kind: "workspace" | "local-vm-browser"; at: string; path: string; bytes: number; vm?: string; slot?: "latest" | "previous" };
type SavedBackups = { root: string | null; backups: SavedBackup[] };
const inputClass = "w-full rounded-lg border border-hairline/50 bg-inset px-3 py-2 text-[14px] text-ink disabled:opacity-50";
const buttonClass = "inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-3 py-2 text-[13px] font-medium text-accent-ink disabled:opacity-40";
const validPassword = (value: string) => value.length >= 12 && value.length <= 1024;

export function WorkspaceBackupSummaryView({ summary }: { summary: WorkspaceBackupSummary }) {
  return <div className="rounded-lg border border-hairline/50 bg-inset p-3">
    <h3 className="text-[14px] font-medium text-ink">{t("backup.preview")}</h3>
    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-[13px]">
      <dt className="text-ink-secondary">{t("backup.date")}</dt><dd className="break-words text-ink">{new Date(summary.createdAt).toLocaleString()}</dd>
      <dt className="text-ink-secondary">{t("backup.version")}</dt><dd className="text-ink">{summary.appVersion}</dd>
      <dt className="text-ink-secondary">{t("backup.bots")}</dt><dd className="text-ink">{summary.bots}</dd>
      <dt className="text-ink-secondary">{t("backup.groups")}</dt><dd className="text-ink">{summary.groups}</dd>
      <dt className="text-ink-secondary">{t("backup.threads")}</dt><dd className="text-ink">{summary.threads}</dd>
      <dt className="text-ink-secondary">{t("backup.messages")}</dt><dd className="text-ink">{summary.messages}</dd>
      <dt className="text-ink-secondary">{t("backup.files")}</dt><dd className="text-ink">{summary.files}</dd>
      <dt className="text-ink-secondary">{t("backup.bytes")}</dt><dd className="text-ink">{summary.bytes.toLocaleString()}</dd>
    </dl>
    {summary.warnings.length > 0 && <ul className="mt-3 list-disc space-y-1 pl-4 text-[12px] text-warning">{summary.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
    <p className="mt-3 text-[12px] text-ink-secondary">{summary.secrets ? t("backup.secretsIncluded") : t("backup.last.noSecrets")}</p>
    {summary.exclusions.length > 0 && <div className="mt-3 text-[12px] text-ink-secondary"><p className="font-medium">{t("backup.exclusions")}</p><ul className="mt-1 list-disc space-y-1 pl-4">{summary.exclusions.map((exclusion, index) => <li key={index}>{exclusion}</li>)}</ul></div>}
  </div>;
}

export function WorkspaceBackupSettings() {
  const exportHelpId = useId();
  const restoreHelpId = useId();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState<"export" | "preview" | "restore" | null>(null);
  const lock = useRef(false);
  const alive = useRef(true);
  const [error, setError] = useState<string | null>(null);
  const [encrypted, setEncrypted] = useState(true);
  const [includeSecrets, setIncludeSecrets] = useState(true);
  const [includeTaskWorkspaces, setIncludeTaskWorkspaces] = useState(false);
  const [progress, setProgress] = useState<WorkspaceBackupProgress | null>(null);
  const [exportPassword, setExportPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [importPassword, setImportPassword] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [uploadedId, setUploadedId] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ id: string; summary: WorkspaceBackupSummary } | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [keep, setKeep] = useState<WorkspaceRestorePart[]>([]);
  const [download, setDownload] = useState<{ url: string; filename: string } | null>(null);
  const [saved, setSaved] = useState<SavedBackups | null>(null);
  const [savedChoice, setSavedChoice] = useState<SavedBackup | null>(null);

  const refreshSaved = async () => {
    try {
      const result: SavedBackups = await api("/api/workspace-backup/saved");
      if (alive.current) setSaved(result);
    } catch {
      if (alive.current) setSaved(null);
    }
  };

  const refresh = async () => {
    try {
      const result: BackupStatus = await api("/api/workspace-backup/status");
      if (alive.current) { setStatus(result); setError(null); }
    } catch (cause) {
      if (alive.current) { setStatus(null); setError(cause instanceof Error ? cause.message : String(cause)); }
    }
  };
  useEffect(() => {
    alive.current = true;
    void refresh();
    void refreshSaved();
    return () => { alive.current = false; };
  }, []);

  // Large workspaces take minutes; show what the server is doing meanwhile.
  useEffect(() => {
    if (busy !== "export" && busy !== "preview") return;
    const timer = setInterval(() => {
      void api("/api/workspace-backup/status").then((result: BackupStatus) => { if (alive.current) setProgress(result.progress ?? null); }, () => {});
    }, 1000);
    return () => { clearInterval(timer); setProgress(null); };
  }, [busy]);

  const perform = async (operation: NonNullable<typeof busy>, work: () => Promise<void>) => {
    if (lock.current || !status || status.busy || status.pendingRestore) return;
    lock.current = true;
    setBusy(operation);
    setError(null);
    try { await work(); }
    catch (cause) { if (alive.current) setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(null); }
  };

  const exportBackup = () => perform("export", async () => {
    if (encrypted && (!validPassword(exportPassword) || exportPassword !== confirmPassword)) return;
    const result: { id: string; filename: string } = await api("/api/workspace-backup/export", {
      method: "POST", body: JSON.stringify(encrypted
        ? { password: exportPassword, encrypted, includeSecrets, includeTaskWorkspaces, clientState: collectWorkspaceClientState() }
        : { encrypted, includeTaskWorkspaces, clientState: collectWorkspaceClientState() }),
    });
    if (alive.current) { setExportPassword(""); setConfirmPassword(""); }
    // Native download streams large archives without buffering them in the
    // renderer. Same-origin cookies/desktop headers preserve owner access.
    if (!alive.current) return;
    void refreshSaved();
    const url = `/api/workspace-backup/download/${encodeURIComponent(result.id)}`;
    setDownload({ url, filename: result.filename });
    const link = document.createElement("a");
    link.href = url;
    link.download = result.filename;
    document.body.append(link);
    link.click();
    link.remove();
  });

  const chooseSaved = (backup: SavedBackup) => perform("preview", async () => {
    const result: { id: string } = await api("/api/workspace-backup/saved/import", { method: "POST", body: JSON.stringify({ path: backup.path }) });
    if (!alive.current) return;
    setFile(null); setUploadedId(result.id); setSavedChoice(backup); setPreview(null); setConfirmation(""); setImportPassword("");
  });

  const revealSaved = (backup: SavedBackup) => {
    void api("/api/workspace-backup/saved/reveal", { method: "POST", body: JSON.stringify({ path: backup.path }) })
      .catch((cause: unknown) => { if (alive.current) setError(cause instanceof Error ? cause.message : String(cause)); });
  };

  const previewBackup = () => perform("preview", async () => {
    if (!file && !uploadedId) return;
    setPreview(null);
    setConfirmation("");
    let id = uploadedId;
    if (!id) {
      const result: { id: string } = await api("/api/workspace-backup/upload", {
        method: "POST", headers: { "content-type": "application/octet-stream" }, body: file,
      });
      id = result.id;
      if (alive.current) setUploadedId(id);
    }
    const result: { id: string; summary: WorkspaceBackupSummary } = await api("/api/workspace-backup/preview", {
      method: "POST", body: JSON.stringify(importPassword ? { id, password: importPassword } : { id }),
    }).catch((cause: unknown) => {
      if (cause instanceof Error && "status" in cause && cause.status === 404 && alive.current) setUploadedId(null);
      throw cause;
    });
    if (alive.current) { setPreview({ id: result.id, summary: result.summary }); setKeep([]); setUploadedId(null); setSavedChoice(null); setImportPassword(""); }
  });

  const restoreBackup = () => perform("restore", async () => {
    if (!preview || confirmation !== "REPLACE" || nothingChosen) return;
    // This stage ID is also the restore ID. Persist it before the request so
    // a lost response still lets this browser recover its own drafts at boot.
    localStorage.setItem(WORKSPACE_RESTORE_MARKER, preview.id);
    try {
      await api("/api/workspace-backup/restore", {
        method: "POST", body: JSON.stringify({ id: preview.id, confirmation: "REPLACE", keep }),
      });
    } catch (cause) {
      if (cause instanceof Error && "status" in cause && cause.status === 404 && alive.current) {
        setPreview(null); setUploadedId(null); setConfirmation("");
      }
      throw cause;
    }
    if (alive.current) { setStatus({ busy: false, pendingRestore: true }); setPreview(null); setConfirmation(""); }
  });

  // Credentials are only a choice when the backup carries them.
  const parts = WORKSPACE_RESTORE_PARTS.filter((part) => part !== "credentials" || preview?.summary.secrets);
  const nothingChosen = parts.every((part) => keep.includes(part));
  const disabled = busy !== null || !status || status.busy || Boolean(status.pendingRestore);
  const exportReady = !encrypted || (validPassword(exportPassword) && exportPassword === confirmPassword);
  const exportBlockedReason = busy === "export" ? "backup.exportHelp.exporting"
    : busy !== null ? "backup.exportHelp.busy"
    : !status ? "backup.exportHelp.checking"
    : status.busy ? "backup.exportHelp.serverBusy"
    : status.pendingRestore ? "backup.restart"
    : !encrypted ? null
    : !exportPassword ? "backup.exportHelp.passwordRequired"
    : exportPassword.length < 12 ? "backup.exportHelp.passwordShort"
    : exportPassword.length > 1024 ? "backup.exportHelp.passwordLong"
    : !confirmPassword ? "backup.exportHelp.confirmRequired"
    : exportPassword !== confirmPassword ? "backup.exportHelp.mismatch" : null;
  const restoreBlockedReason = !preview ? null
    : busy === "restore" ? "backup.restoring"
    : disabled ? (busy !== null ? "backup.exportHelp.busy" : !status ? "backup.exportHelp.checking" : status.busy ? "backup.exportHelp.serverBusy" : null)
    : nothingChosen ? "backup.restoreHelp.nothingChosen"
    : !confirmation ? "backup.restoreHelp.confirmRequired"
    : confirmation !== "REPLACE" ? "backup.restoreHelp.confirmExact" : null;
  return <div className="flex flex-col gap-4">
    <p className="text-[13px] leading-relaxed text-ink-secondary">{t("backup.scope")}</p>
    <p className="text-[13px] leading-relaxed text-ink-secondary">{t("backup.excluded")}</p>
    <p className="text-[13px] leading-relaxed text-ink-secondary">{t("backup.privacy")}</p>
    {error && <p role="alert" className="break-words text-[13px] text-danger">{error}</p>}
    {progress && <p role="status" className="text-[13px] text-ink-secondary">{t("backup.progress", { phase: t(`backup.phase.${progress.phase}`), files: (progress.files ?? 0).toLocaleString() })}</p>}
    {status?.lastRestore && <LastRestoreView restore={status.lastRestore} safetyCopyPath={status.safetyCopyPath ?? null} />}
    {status?.pendingRestore ? <div role="status" className="rounded-xl border border-warning/40 bg-warning/10 p-4 text-[13px] text-ink">{t("backup.restart")}</div> : <>
      {(!status || status.busy) && <div role="status" className="flex items-center gap-3 text-[13px] text-ink-secondary"><span>{status?.busy ? t("backup.serverBusy") : t("backup.checkStatus")}</span><button type="button" onClick={() => void refresh()} className="underline">{t("connectors.action.retry")}</button></div>}
      <Card title={t("backup.export")} subtitle={t("backup.passwordHint")}>
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void exportBackup(); }}>
          <label className="flex items-center gap-2 text-[13px] text-ink"><input type="checkbox" checked={encrypted} disabled={disabled} onChange={(event) => setEncrypted(event.target.checked)} />{t("backup.encrypt")}</label>
          {encrypted ? <>
            <label className="text-[13px] text-ink">{t("backup.exportPassword")}<input type="password" autoComplete="new-password" minLength={12} maxLength={1024} required aria-describedby={exportBlockedReason ? exportHelpId : undefined} disabled={disabled} value={exportPassword} onChange={(event) => setExportPassword(event.target.value)} className={`${inputClass} mt-1`} /></label>
            <label className="text-[13px] text-ink">{t("backup.confirmPassword")}<input type="password" autoComplete="new-password" minLength={12} maxLength={1024} required aria-describedby={exportBlockedReason ? exportHelpId : undefined} disabled={disabled} value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} className={`${inputClass} mt-1`} /></label>
            <label className="flex items-start gap-2 text-[13px] text-ink"><input type="checkbox" className="mt-0.5" checked={includeSecrets} disabled={disabled} onChange={(event) => setIncludeSecrets(event.target.checked)} /><span>{t("backup.includeSecrets")}<span className="block text-[12px] text-ink-secondary">{t("backup.includeSecretsHint")}</span></span></label>
          </> : <p className="text-[13px] text-warning">{t("backup.unencryptedNote")}</p>}
          <label className="flex items-start gap-2 text-[13px] text-ink"><input type="checkbox" className="mt-0.5" checked={includeTaskWorkspaces} disabled={disabled} onChange={(event) => setIncludeTaskWorkspaces(event.target.checked)} /><span>{t("backup.includeTaskWorkspaces")}<span className="block text-[12px] text-ink-secondary">{t("backup.includeTaskWorkspacesHint")}</span></span></label>
          <p id={exportHelpId} role="status" aria-live="polite" className="text-[13px] text-ink-secondary">{exportBlockedReason ? t(exportBlockedReason) : null}</p>
          <button type="submit" aria-describedby={exportBlockedReason ? exportHelpId : undefined} disabled={disabled || !exportReady} className={buttonClass}>{busy === "export" ? <Loader2 aria-hidden="true" size={15} className="animate-spin" /> : <Download aria-hidden="true" size={15} />}{busy === "export" ? t("backup.exporting") : t("backup.export")}</button>
          {download && <a href={download.url} download={download.filename} className="break-all text-[13px] text-accent-text underline">{t("backup.downloadAgain", { filename: download.filename })}</a>}
        </form>
      </Card>
      {saved?.root && <Card title={t("backup.saved.title")} subtitle={t("backup.saved.subtitle", { folder: saved.root })}>
        {saved.backups.length === 0
          ? <p className="text-[13px] text-ink-secondary">{t("backup.saved.none")}</p>
          : <ul className="flex flex-col divide-y divide-hairline/40">
            {saved.backups.map((backup) => <li key={backup.path} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-[13px]">
              <div className="min-w-0 flex-1">
                <div className="text-ink">{backup.kind === "workspace" ? t("backup.saved.workspace") : t(backup.slot === "previous" ? "backup.saved.browserPrevious" : "backup.saved.browserLatest", { vm: backup.vm === "shared" ? t("backup.saved.sharedVm") : backup.vm ?? "" })}</div>
                <div className="text-ink-secondary">{new Date(backup.at).toLocaleString()} · {formatBytes(backup.bytes)}</div>
              </div>
              {window.ogb && <button type="button" onClick={() => revealSaved(backup)} className="inline-flex items-center gap-1 text-accent-text underline"><FolderOpen aria-hidden="true" size={14} />{t("backup.saved.reveal")}</button>}
              {backup.kind === "workspace" && <button type="button" disabled={disabled} onClick={() => void chooseSaved(backup)} className="text-accent-text underline disabled:opacity-40">{t("backup.saved.import")}</button>}
            </li>)}
          </ul>}
      </Card>}
      <Card title={t("backup.import")} subtitle={t("backup.importHint")}>
        <form className="flex flex-col gap-3" onSubmit={(event) => { event.preventDefault(); void previewBackup(); }}>
          <label className="text-[13px] text-ink">{t("backup.file")}<input type="file" accept=".ombbackup" disabled={disabled} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setUploadedId(null); setSavedChoice(null); setPreview(null); setConfirmation(""); setImportPassword(""); setError(null); }} className="mt-1 block w-full min-w-0 rounded-lg border border-hairline/50 bg-inset p-2 text-[13px] text-ink file:mr-3 file:rounded file:border-0 file:bg-control file:px-2 file:py-1 file:text-ink disabled:opacity-50" /></label>
          {savedChoice && !preview && <p className="break-all text-[13px] text-ink">{t("backup.saved.chosen", { name: savedChoice.path.split(/[\\/]/).pop() ?? savedChoice.path })}</p>}
          {!preview && <><label className="text-[13px] text-ink">{t("backup.importPassword")}<input type="password" autoComplete="off" maxLength={1024} disabled={disabled || (!file && !savedChoice)} value={importPassword} onChange={(event) => setImportPassword(event.target.value)} className={`${inputClass} mt-1`} /></label><button type="submit" disabled={disabled || (!file && !savedChoice)} className={buttonClass}>{busy === "preview" ? <Loader2 aria-hidden="true" size={15} className="animate-spin" /> : <Upload aria-hidden="true" size={15} />}{busy === "preview" ? t("backup.validating") : t("backup.validate")}</button></>}
        </form>
        {preview && <div className="mt-4 flex flex-col gap-3">
          <WorkspaceBackupSummaryView summary={preview.summary} />
          <fieldset className="flex flex-col gap-2 text-[13px] text-ink">
            <legend className="mb-1 font-medium">{t("backup.parts.title")}</legend>
            {parts.map((part) => <label key={part} className="flex items-start gap-2"><input type="checkbox" className="mt-0.5" disabled={disabled || (part === "credentials" && keep.includes("settings"))} checked={!keep.includes(part)} onChange={(event) => setKeep((current) => event.target.checked ? current.filter((value) => value !== part) : [...new Set([...current, part, ...(part === "settings" ? ["credentials" as const] : [])])])} /><span>{t(`backup.parts.${part}`)}<span className="block text-[12px] text-ink-secondary">{t(`backup.parts.${part}Hint`)}</span></span></label>)}
            <p className="text-[12px] text-ink-secondary">{t("backup.parts.keepHint")}</p>
          </fieldset>
          <p className="text-[13px] leading-relaxed text-danger">{t("backup.replaceWarning")}</p>
          <p className="text-[13px] leading-relaxed text-danger">{t("backup.trustWarning")}</p>
          <label className="text-[13px] text-ink">{t("backup.confirmReplace")}<input value={confirmation} autoComplete="off" spellCheck={false} disabled={disabled} onChange={(event) => setConfirmation(event.target.value)} className={`${inputClass} mt-1`} /></label>
          <p id={restoreHelpId} role="status" aria-live="polite" className="text-[13px] text-ink-secondary">{restoreBlockedReason ? t(restoreBlockedReason) : null}</p>
          <button type="button" aria-describedby={restoreBlockedReason ? restoreHelpId : undefined} disabled={disabled || nothingChosen || confirmation !== "REPLACE"} onClick={() => void restoreBackup()} className="rounded-lg bg-danger px-3 py-2 text-[13px] font-medium text-danger-ink disabled:opacity-40">{busy === "restore" ? t("backup.restoring") : t("backup.replace")}</button>
        </div>}
      </Card>
    </>}
  </div>;
}

/** After a restore: what came back, and what to sign in to or clone again. */
function LastRestoreView({ restore, safetyCopyPath }: { restore: LastRestore; safetyCopyPath: string | null }) {
  const list = (items: string[]) => <ul className="mt-1 list-disc space-y-1 pl-4 break-all">{items.map((item) => <li key={item}>{item}</li>)}</ul>;
  return <Card title={t("backup.last.title")}>
    <div className="flex flex-col gap-2 text-[13px] text-ink">
      <p className={restore.secrets === "applied" ? "" : "text-warning"}>{t(restore.secrets === "applied" ? "backup.last.secretsApplied" : restore.secretsIncluded ? "backup.last.secretsFailed" : "backup.last.noSecrets")}</p>
      <p>{t("backup.last.reauth")}</p>
      {restore.unresolvedPaths.length > 0 && <div className="text-warning">{t("backup.last.unresolved")}{list(restore.unresolvedPaths)}</div>}
      {restore.checkouts.length > 0 && <div>{t("backup.last.checkouts")}{list(restore.checkouts.map((checkout) => `${checkout.path} (${checkout.remote})`))}</div>}
      {safetyCopyPath && <p className="break-all text-ink-secondary">{t("backup.last.safety", { path: safetyCopyPath })}</p>}
    </div>
  </Card>;
}

function pendingRestoreId(): string | null {
  try { return localStorage.getItem(WORKSPACE_RESTORE_MARKER); } catch { return null; }
}

/** Do not mount stale composer caches before the initiating browser recovers. */
export function WorkspaceBackupRecovery({ children }: { children: ReactNode }) {
  const [restoreId] = useState(pendingRestoreId);
  const [ready, setReady] = useState(!restoreId);
  const [error, setError] = useState<string | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!restoreId) return;
    let alive = true;
    setError(null);
    void (async () => {
      const status: BackupStatus = await api("/api/workspace-backup/status");
      if (!alive) return;
      if (status.pendingRestore) { setRestartRequired(true); return; }
      if (status.lastRestoreId !== restoreId) {
        localStorage.removeItem(WORKSPACE_RESTORE_MARKER);
        setReady(true);
        return;
      }
      const result = await api("/api/workspace-backup/client-state", { method: "POST", body: JSON.stringify({ restoreId }) });
      if (!alive) return;
      applyWorkspaceClientState(result.clientState, localStorage, result.keep);
      localStorage.removeItem(WORKSPACE_RESTORE_MARKER);
      window.location.reload();
    })().catch((cause) => { if (alive) setError(cause instanceof Error ? cause.message : String(cause)); });
    return () => { alive = false; };
  }, [restoreId, attempt]);
  if (ready) return children;
  const continueWithoutDrafts = () => {
    try {
      localStorage.removeItem(WORKSPACE_RESTORE_MARKER);
      // Re-enter normal bootstrap so expired sessions can reach sign-in.
      window.location.reload();
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
  };
  return <main className="flex h-dvh flex-col items-center justify-center gap-4 bg-app p-6 text-ink">
    <p className="max-w-lg text-[14px]">{restartRequired ? t("backup.restart") : t("backup.recovering")}</p>
    {error && <p role="alert" className="max-w-lg break-words text-[13px] text-danger">{error}</p>}
    {(error || restartRequired) && <button type="button" className={buttonClass} onClick={() => { setRestartRequired(false); setAttempt((value) => value + 1); }}>{t("connectors.action.retry")}</button>}
    {error && <>
      <p className="max-w-lg text-[13px] text-ink-secondary">{t("backup.skipDraftsHint")}</p>
      <button type="button" className="rounded-lg border border-hairline/50 bg-control px-3 py-2 text-[13px] font-medium text-ink" onClick={continueWithoutDrafts}>{t("backup.skipDrafts")}</button>
    </>}
  </main>;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
