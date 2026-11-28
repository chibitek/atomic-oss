// Small pieces every setup wizard screen shares, so the screens read as one
// surface: the "What is this?" and "Show details" expanders, a progress bar,
// a plain error with Try again and Get help, a done line, and the hook that
// starts a server job and follows it until it finishes.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, ExternalLink, HelpCircle, Loader2, Mail } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { api, ApiError } from "@/state/store";

export const secondaryButton =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-hairline/50 bg-control px-3 py-2 text-[13px] font-medium text-ink transition-colors hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";
export const primaryButton =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-accent px-3.5 py-2 text-[13px] font-semibold text-white transition-[filter,transform] hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";

/** "What is this?": the plain-language background for a step, closed by default. */
export function WhatIsThis({ children }: { children: ReactNode }) {
  return (
    <details className="group mt-3 rounded-xl border border-hairline/40 bg-card/60 px-3 py-2 text-[12.5px] leading-relaxed text-ink-secondary">
      <summary className="flex cursor-pointer select-none items-center gap-1.5 font-medium text-ink-secondary outline-none hover:text-ink focus-visible:text-ink">
        <HelpCircle size={13} aria-hidden="true" />
        {t("setup.whatIsThis")}
      </summary>
      <div className="mt-2 space-y-2">{children}</div>
    </details>
  );
}

/** Technical output, only when asked for. Never raw by default. */
export function ShowDetails({ detail }: { detail?: string | null }) {
  if (!detail?.trim()) return null;
  return (
    <details className="mt-2 rounded-lg border border-hairline/40 bg-app px-2.5 py-1.5 text-[11.5px] text-ink-secondary">
      <summary className="cursor-pointer select-none outline-none hover:text-ink focus-visible:text-ink">{t("setup.showDetails")}</summary>
      <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed">{detail}</pre>
    </details>
  );
}

export function formatSize(bytes: number): string {
  const gb = bytes / 1024 ** 3;
  if (gb >= 1) return t("setup.sizeGb", { size: gb.toFixed(1) });
  return t("setup.sizeMb", { size: String(Math.max(1, Math.round(bytes / 1024 ** 2))) });
}

/** A labelled bar; indeterminate until a total is known. */
export function ProgressBar({ label, received, total }: { label: string; received?: number; total?: number }) {
  const known = typeof total === "number" && total > 0 && typeof received === "number";
  const percent = known ? Math.min(100, Math.round((received! / total!) * 100)) : undefined;
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between gap-3 text-[12px] text-ink-secondary">
        <span className="flex items-center gap-1.5" role="status">
          <Loader2 size={12} className="animate-spin" aria-hidden="true" />
          {label}
        </span>
        {known && <span className="tabular-nums">{t("setup.progressOf", { done: formatSize(received!), total: formatSize(total!) })}</span>}
      </div>
      <div
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-inset"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(percent === undefined ? {} : { "aria-valuenow": percent })}
      >
        <div
          className={cn("h-full rounded-full bg-accent transition-[width] duration-300", percent === undefined && "w-1/3 animate-pulse")}
          style={percent === undefined ? undefined : { width: `${percent}%` }}
        />
      </div>
    </div>
  );
}

/** Who to ask for help with setup: Erick Grau. */
export const SUPPORT_EMAIL = "erick.grau@example.invalid";
export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Help setting up Atomic")}`;

/** A plain error with the way forward, always: Try again (when it can be
 * retried) and Get help, which emails Chibitek support. The technical part
 * stays behind Show details. */
export function ErrorBox({ message, detail, onRetry }: { message: string; detail?: string | null; onRetry?: () => void }) {
  return (
    <div role="alert" className="mt-3 rounded-xl border border-danger/25 bg-danger/10 px-3 py-2.5">
      <div className="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink">
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden="true" />
        <span>{message}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {onRetry && (
          <button type="button" onClick={onRetry} className={secondaryButton}>
            {t("setup.tryAgain")}
          </button>
        )}
        <SupportButton />
        <SaveDiagnosticsButton />
      </div>
      <ShowDetails detail={detail} />
    </div>
  );
}

/** Save diagnostics (the same file as Settings > General): the setup log with
 * every engine check and install output, so a failure can be sent to us as
 * it happened. Desktop app only. */
export function SaveDiagnosticsButton() {
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  const [path, setPath] = useState("");
  if (typeof window === "undefined" || !window.ogb?.exportDiagnostics) return null;
  const save = async () => {
    setState("saving");
    try {
      const saved = await window.ogb!.exportDiagnostics!();
      if (saved) {
        setPath(saved);
        setState("saved");
      } else setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <>
      <button type="button" onClick={() => void save()} disabled={state === "saving"} className={secondaryButton}>
        {state === "saving" ? t("settings.diagnostics.exporting") : t("setup.saveDiagnostics")}
      </button>
      {state === "saved" && <span role="status" className="self-center break-all text-[12px] text-ink-secondary">{t("settings.diagnostics.saved", { path })}</span>}
      {state === "failed" && <span role="alert" className="self-center text-[12px] text-danger">{t("setup.saveDiagnosticsFailed")}</span>}
    </>
  );
}

/** Get help: a new email to Erick Grau in a browser. The desktop app
 * opens only web links (electron/app-permissions.mjs), so there it copies the
 * address and says so. */
export function SupportButton() {
  const [copied, setCopied] = useState(false);
  const help = () => {
    if (!window.ogb?.openExternal) {
      window.open(SUPPORT_MAILTO, "_blank", "noopener,noreferrer");
      return;
    }
    void navigator.clipboard?.writeText(SUPPORT_EMAIL).then(() => setCopied(true)).catch(() => setCopied(true));
  };
  return (
    <>
      <button type="button" onClick={help} className={secondaryButton}>
        <Mail size={13} aria-hidden="true" />
        {t("setup.getHelp", { email: SUPPORT_EMAIL })}
      </button>
      {copied && <span role="status" className="self-center text-[12px] text-ink-secondary">{t("setup.helpCopied", { email: SUPPORT_EMAIL })}</span>}
    </>
  );
}

export function DoneLine({ children }: { children: ReactNode }) {
  return (
    <p role="status" className="mt-3 flex items-center gap-2 text-[13px] font-medium text-success">
      <CheckCircle2 size={16} aria-hidden="true" />
      {children}
    </p>
  );
}

/** Opens a vendor page in the person's browser, never inside the app window. */
export function openExternal(url: string): void {
  if (window.ogb?.openExternal) void window.ogb.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function ExternalButton({ href, label, primary = false }: { href: string; label: string; primary?: boolean }) {
  return (
    <button type="button" onClick={() => openExternal(href)} className={primary ? primaryButton : secondaryButton}>
      <ExternalLink size={13} aria-hidden="true" />
      {label}
    </button>
  );
}

// ── jobs ──────────────────────────────────────────────────────────────

export interface SetupJobView {
  id: string;
  kind: string;
  state: "running" | "succeeded" | "failed" | "cancelled";
  phase?: string;
  received?: number;
  total?: number;
  reason?: string;
  detail?: string;
  url?: string;
  code?: string;
}

const REASON_COPY: Record<string, LocaleKey> = {
  download: "setup.error.download",
  verify: "setup.error.verify",
  refused: "setup.error.verify",
  timeout: "setup.error.timeout",
  "missing-cli": "setup.error.missingCli",
  "no-installer": "setup.error.noInstaller",
  unsupported: "setup.error.unsupported",
  install: "setup.error.install",
  "not-installed": "setup.error.notInstalled",
  expired: "setup.error.expired",
  failed: "setup.error.failed",
  lost: "setup.error.lost",
  unreachable: "setup.error.unreachable",
  "unknown-engine": "setup.error.unknownEngine",
};

/** One plain sentence for why a job stopped. The technical part goes under Show details. */
export function jobErrorText(job: Pick<SetupJobView, "reason"> | null | undefined): string {
  return t(REASON_COPY[job?.reason ?? "failed"] ?? "setup.error.failed");
}

/** Start a setup job on the server and follow it until it finishes. */
export function useSetupJob(onFinished?: (job: SetupJobView) => void) {
  const [job, setJob] = useState<SetupJobView | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);

  // Polls that fail in a row. The server answers a poll in milliseconds, so
  // a minute of failures means it is gone or stuck: say so instead of
  // spinning forever.
  const misses = useRef(0);
  useEffect(() => {
    if (!job || job.state !== "running") return;
    const timer = window.setTimeout(() => {
      void api<{ job: SetupJobView }>(`/api/setup/jobs/${encodeURIComponent(job.id)}`, { timeoutMs: 10_000 })
        .then(({ job: next }) => {
          if (!live.current) return;
          misses.current = 0;
          setJob(next);
          if (next.state !== "running") finished.current?.(next);
        })
        .catch((error: unknown) => {
          if (!live.current) return;
          misses.current += 1;
          // 404: the server restarted and forgot the task. It will not come back.
          const gone = error instanceof ApiError && error.status === 404;
          if (gone || misses.current >= 60) {
            const ended: SetupJobView = { ...job, state: "failed", reason: gone ? "lost" : "unreachable", detail: error instanceof Error ? error.message : String(error) };
            setJob(ended);
            finished.current?.(ended);
            return;
          }
          // a missed poll is retried by the next render's timer
          setJob((current) => (current ? { ...current } : current));
        });
    }, 700);
    return () => window.clearTimeout(timer);
  }, [job]);

  const start = useCallback(async (kind: string, instanceId?: string) => {
    setStartError(null);
    try {
      const { job: started } = await api<{ job: SetupJobView }>("/api/setup/jobs", {
        method: "POST",
        body: JSON.stringify({ kind, ...(instanceId ? { instanceId } : {}) }),
        timeoutMs: 15_000,
      });
      if (!live.current) return;
      setJob(started);
      if (started.state !== "running") finished.current?.(started);
    } catch (error) {
      if (live.current) setStartError(error instanceof Error ? error.message : String(error));
    }
  }, []);

  const cancel = useCallback(async () => {
    if (!job) return;
    await api(`/api/setup/jobs/${encodeURIComponent(job.id)}`, { method: "DELETE", timeoutMs: 10_000 }).catch(() => {});
    setJob((current) => (current ? { ...current, state: "cancelled" } : current));
  }, [job]);

  const reset = useCallback(() => {
    setJob(null);
    setStartError(null);
  }, []);

  return { job, start, cancel, reset, startError };
}
