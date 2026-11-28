// Step 4: Atomic Engine, Chibitek's own engine (the `atomic` command, a fork
// of Hermes). Atomic installs it itself on every OS: the pinned package from
// Atomic's update feed, checked and unpacked by the server
// (server/atomic-engine-runtime.ts), through the same engine-install job as
// the other engines. A computer with no package yet says so plainly.
import { useEffect, useState } from "react";
import { Download, Loader2, RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useStore, type InstanceInfo } from "@/state/store";
import { DoneLine, ErrorBox, formatSize, jobErrorText, primaryButton, ProgressBar, secondaryButton, ShowDetails, useSetupJob, WhatIsThis, type SetupJobView } from "../parts";

export const ATOMIC_ENGINE_ID = "atomic-engine";

export type AtomicEnginePhase = "checking" | "ready" | "installable" | "installing" | "installFailed" | "notInstalled" | "absent";

export function atomicEnginePhase(loaded: boolean, instance: InstanceInfo | undefined, job: SetupJobView | null = null): AtomicEnginePhase {
  if (!loaded) return "checking";
  if (!instance) return "absent";
  if (instance.snapshot.state === "available") return "ready";
  if (job?.kind === "engine-install" && job.state === "running") return "installing";
  if (job?.kind === "engine-install" && job.state === "failed") return "installFailed";
  return instance.install?.managed ? "installable" : "notInstalled";
}

export function AtomicEngineView({ phase, chibitek, checking, onCheck, onInstall, job, downloadBytes }: {
  phase: AtomicEnginePhase;
  chibitek: boolean | undefined;
  checking: boolean;
  onCheck: () => void;
  onInstall?: () => void;
  job?: SetupJobView | null;
  downloadBytes?: number;
}) {
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.atomicEngine.intro")}</p>
      <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5" data-phase={phase}>
        {phase === "checking" && (
          <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            {t("setup.atomicEngine.checking")}
          </p>
        )}
        {phase === "ready" && <DoneLine>{t("setup.atomicEngine.ready")}</DoneLine>}
        {phase === "installable" && (
          <>
            <p className="text-[13px] leading-relaxed text-ink">{t("setup.atomicEngine.installIntro", { size: formatSize(downloadBytes ?? 0) })}</p>
            <button type="button" onClick={onInstall} className={cn(primaryButton, "mt-3 w-full")}>
              <Download size={14} aria-hidden="true" />
              {t("setup.atomicEngine.install")}
            </button>
          </>
        )}
        {phase === "installing" && (
          <>
            <ProgressBar label={t("setup.atomicEngine.installing")} />
            <ShowDetails detail={job?.detail} />
          </>
        )}
        {phase === "installFailed" && <ErrorBox message={jobErrorText(job)} detail={job?.detail} onRetry={onInstall} />}
        {(phase === "notInstalled" || phase === "absent") && (
          <>
            <span className="inline-flex rounded-full bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-secondary">{t("setup.optional")}</span>
            <p className="mt-2 text-[13px] leading-relaxed text-ink">{t("setup.atomicEngine.notYet")}</p>
            <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-secondary">
              {chibitek ? t("setup.atomicEngine.askChibitek") : t("setup.atomicEngine.others")}
            </p>
            {phase === "notInstalled" && (
              <button type="button" onClick={onCheck} disabled={checking} className={`${secondaryButton} mt-3`}>
                <RefreshCw size={13} className={checking ? "animate-spin" : ""} aria-hidden="true" />
                {checking ? t("common.checking") : t("common.checkAgain")}
              </button>
            )}
          </>
        )}
      </div>
      <WhatIsThis>
        <p>{t("setup.atomicEngine.what")}</p>
      </WhatIsThis>
    </div>
  );
}

export function AtomicEngineStep({ chibitek, onReady }: { chibitek: boolean | undefined; onReady: () => void }) {
  const { state, refreshInstances } = useStore();
  const [loaded, setLoaded] = useState(state.instances.length > 0);
  const [checking, setChecking] = useState(false);
  const { job, start } = useSetupJob(() => void refreshInstances().catch(() => {}));
  const instance = state.instances.find((entry) => entry.instanceId === ATOMIC_ENGINE_ID);
  const phase = atomicEnginePhase(loaded, instance, job);
  const check = () => {
    setChecking(true);
    void refreshInstances().catch(() => {}).finally(() => {
      setChecking(false);
      setLoaded(true);
    });
  };
  useEffect(check, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (phase === "ready") onReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase]);
  return (
    <AtomicEngineView
      phase={phase}
      chibitek={chibitek}
      checking={checking}
      onCheck={check}
      onInstall={() => void start("engine-install", ATOMIC_ENGINE_ID)}
      job={job}
      downloadBytes={instance?.install?.managed?.downloadBytes}
    />
  );
}
