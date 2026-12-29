import type { ReactNode } from "react";
import { Download, Loader2 } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { CommandRow } from "../../EngineSetup";
import { DoneLine, ErrorBox, jobErrorText, primaryButton, secondaryButton, ProgressBar, ShowDetails, type SetupJobView } from "../parts";
import type { EnginePhase } from "./ConnectStep";

const INSTALL_PHASE_COPY: Record<string, LocaleKey> = {
  downloading: "setup.connect.phase.downloading",
  installing: "setup.connect.phase.installing",
  checking: "setup.connect.phase.checking",
};

export function EngineConnectView({
  name,
  phase,
  job,
  terminalCommand,
  onInstall,
  onRetryTest,
  onRecheck,
  signIn,
  testDetail,
  startError,
  notFoundReason,
  location,
  windows = false,
  notOnWindows = false,
}: {
  name: string;
  phase: EnginePhase;
  /** Why the engine's check came back "not installed": where Atomic looked
   * and what the program said. Under Show details. */
  notFoundReason?: string | null;
  /** Where the engine's program was found, once it was. */
  location?: string | null;
  /** Windows wording: PowerShell and Enter, not Terminal and Return. */
  windows?: boolean;
  /** Windows, and the vendor has no Windows CLI: say so instead of offering an install. */
  notOnWindows?: boolean;
  job?: SetupJobView | null;
  /** The vendor's own one-liner, offered only after the in-app install failed. */
  terminalCommand?: string | null;
  onInstall: () => void;
  onRetryTest: () => void;
  /** Check the engines again after the list could not be fetched. */
  onRecheck?: () => void;
  /** The install could not even be started (the server refused or did not answer). */
  startError?: string | null;
  /** The engine's own sign-in, for the needsSignIn phase. */
  signIn?: ReactNode;
  testDetail?: string | null;
}) {
  return (
    <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5" data-phase={phase}>
      {phase === "checking" && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t("setup.connect.checking", { name })}
        </p>
      )}
      {phase === "checkFailed" && <ErrorBox message={t("setup.connect.checkFailed", { name })} onRetry={onRecheck} />}
      {phase === "unavailable" && <p className="text-[13px] leading-relaxed text-ink-secondary">{t("setup.connect.unavailable", { name })}</p>}
      {phase === "notInstalled" && notOnWindows && (
        <p className="text-[13px] leading-relaxed text-ink-secondary">{t("setup.connect.notOnWindows", { name })}</p>
      )}
      {phase === "notInstalled" && !notOnWindows && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t(windows ? "setup.connect.installIntroWindows" : "setup.connect.installIntro", { name })}</p>
          <button type="button" onClick={onInstall} className={cn(primaryButton, "mt-3 w-full")}>
            <Download size={14} aria-hidden="true" />
            {t("setup.connect.install", { name })}
          </button>
          {startError && <ErrorBox message={t("setup.error.failed")} detail={startError} onRetry={onInstall} />}
          {onRecheck && (
            <button type="button" onClick={onRecheck} className={cn(secondaryButton, "mt-2 w-full")}>
              {t("setup.connect.recheckInstalled", { name })}
            </button>
          )}
          <ShowDetails detail={notFoundReason} />
        </>
      )}
      {phase === "installing" && (
        <>
          <ProgressBar
            label={t((INSTALL_PHASE_COPY[job?.phase ?? ""] ?? "setup.connect.phase.installing") as LocaleKey, { name })}
            received={job?.phase === "downloading" ? job.received : undefined}
            total={job?.phase === "downloading" ? job.total : undefined}
          />
          <ShowDetails detail={job?.detail} />
        </>
      )}
      {phase === "installFailed" && (
        <>
          <ErrorBox
            message={windows && job?.reason === "no-installer" ? t("setup.error.noInstallerWindows") : jobErrorText(job)}
            detail={job?.detail}
            onRetry={onInstall}
          />
          {terminalCommand && (
            <details className="mt-3 rounded-lg border border-hairline/40 bg-app px-2.5 py-2 text-[12px] text-ink-secondary">
              <summary className="cursor-pointer select-none outline-none hover:text-ink focus-visible:text-ink">
                {t(windows ? "setup.connect.terminalFallbackWindows" : "setup.connect.terminalFallback")}
              </summary>
              <p className="mt-2 leading-relaxed">{t(windows ? "setup.connect.terminalFallbackHelpWindows" : "setup.connect.terminalFallbackHelp")}</p>
              <CommandRow command={terminalCommand} actionLabel={t(windows ? "engineSetup.openInstallWindows" : "engineSetup.openInstall")} compact />
            </details>
          )}
        </>
      )}
      {location && (phase === "needsSignIn" || phase === "testing" || phase === "tested" || phase === "testFailed") && (
        <p className="mb-2 break-all text-[12px] text-ink-secondary" data-testid="engine-location">{t("setup.connect.foundAt", { name, path: location })}</p>
      )}
      {phase === "needsSignIn" && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t("setup.connect.signInIntro", { name })}</p>
          {signIn}
        </>
      )}
      {phase === "testing" && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t("setup.connect.testing", { name })}
        </p>
      )}
      {phase === "tested" && <DoneLine>{t("setup.connect.tested", { name })}</DoneLine>}
      {phase === "testFailed" && <ErrorBox message={t("setup.connect.testFailed", { name })} detail={testDetail} onRetry={onRetryTest} />}
    </div>
  );
}

