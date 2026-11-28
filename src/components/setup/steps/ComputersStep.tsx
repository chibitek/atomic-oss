// Step 8 (optional, skipped by default): a separate computer bots can use.
// The default is "Use a cloud computer later". The local option downloads
// Podman's official installer after a click (verified, with progress), opens
// it in Apple's Installer, then starts Podman's machine; no command line.
import { useCallback, useEffect, useState } from "react";
import { Cloud, Download, Monitor, RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api } from "@/state/store";
import { DoneLine, ErrorBox, jobErrorText, primaryButton, ProgressBar, secondaryButton, ShowDetails, useSetupJob, WhatIsThis, type SetupJobView } from "../parts";

export interface PodmanView {
  arch: string;
  platform: string;
  installed: boolean;
  running: boolean;
}


export function ComputersView({
  podman,
  wantsLocal,
  download,
  machine,
  onChooseLocal,
  onLater,
  onDownload,
  onCheck,
  onStart,
}: {
  podman: PodmanView | null;
  wantsLocal: boolean;
  download: SetupJobView | null;
  machine: SetupJobView | null;
  onChooseLocal: () => void;
  onLater: () => void;
  onDownload: () => void;
  onCheck: () => void;
  onStart: () => void;
}) {
  if (!wantsLocal) {
    return (
      <div className="mt-4 grid gap-2 sm:grid-cols-2">
        <button type="button" data-primary="" onClick={onLater} aria-label={t("setup.computers.later")} aria-describedby="computers-later-detail" className="flex flex-col items-start gap-1.5 rounded-xl border border-accent bg-accent/10 p-3.5 text-left">
          <Cloud size={18} className="text-ink-secondary" aria-hidden="true" />
          <span className="text-[13.5px] font-semibold text-ink">{t("setup.computers.later")}</span>
          <span id="computers-later-detail" className="text-[12px] leading-snug text-ink-secondary">{t("setup.computers.laterDetail")}</span>
        </button>
        <button type="button" onClick={onChooseLocal} aria-label={t("setup.computers.local")} aria-describedby="computers-local-detail" className="flex flex-col items-start gap-1.5 rounded-xl border border-hairline/50 bg-card p-3.5 text-left hover:bg-raised/40">
          <Monitor size={18} className="text-ink-secondary" aria-hidden="true" />
          <span className="text-[13.5px] font-semibold text-ink">{t("setup.computers.local")}</span>
          <span id="computers-local-detail" className="text-[12px] leading-snug text-ink-secondary">{t("setup.computers.localDetail")}</span>
        </button>
      </div>
    );
  }
  if (!podman) return <ProgressBar label={t("setup.computers.checking")} />;
  if (podman.platform !== "darwin" || !["arm64", "x64"].includes(podman.arch)) {
    return <p className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5 text-[13px] leading-relaxed text-ink">{t("setup.computers.unsupported")}</p>;
  }
  return (
    <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5" data-podman={podman.installed ? (podman.running ? "running" : "installed") : "missing"}>
      {!podman.installed && download?.state !== "running" && download?.state !== "succeeded" && download?.state !== "failed" && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t("setup.computers.podmanIntro")}</p>
          <button type="button" onClick={onDownload} className={cn(primaryButton, "mt-3 w-full")}>
            <Download size={14} aria-hidden="true" />
            {t("setup.computers.download")}
          </button>
          <p className="mt-1.5 text-center text-[11px] text-ink-secondary">{t("setup.computers.downloadNote")}</p>
        </>
      )}
      {download?.state === "running" && (
        <>
          <ProgressBar label={t(download.phase === "downloading" ? "setup.computers.phase.downloading" : download.phase === "verifying" ? "setup.computers.phase.verifying" : "setup.computers.phase.opening")} received={download.received} total={download.total} />
          <ShowDetails detail={download.detail} />
        </>
      )}
      {!podman.installed && download?.state === "succeeded" && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t("setup.computers.finishInstaller")}</p>
          <button type="button" onClick={onCheck} className={cn(secondaryButton, "mt-3")}>
            <RefreshCw size={13} aria-hidden="true" />
            {t("setup.computers.installedCheck")}
          </button>
          <button type="button" onClick={onDownload} className={cn(secondaryButton, "mt-3 ml-2")}>
            {t("setup.computers.reopenInstaller")}
          </button>
        </>
      )}
      {!podman.installed && download?.state === "failed" && <ErrorBox message={jobErrorText(download)} detail={download.detail} onRetry={onDownload} />}
      {podman.installed && !podman.running && machine?.state !== "running" && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t("setup.computers.startIntro")}</p>
          <button type="button" onClick={onStart} className={cn(primaryButton, "mt-3 w-full")}>
            {t("setup.computers.start")}
          </button>
          {machine?.state === "failed" && <ErrorBox message={jobErrorText(machine)} detail={machine.detail} onRetry={onStart} />}
        </>
      )}
      {machine?.state === "running" && <ProgressBar label={t("setup.computers.starting")} />}
      {podman.installed && podman.running && <DoneLine>{t("setup.computers.ready")}</DoneLine>}
    </div>
  );
}

export function ComputersStep({ onReady, onLater = () => {}, localOnly = false }: { onReady: () => void; onLater?: () => void; localOnly?: boolean }) {
  const [wantsLocal, setWantsLocal] = useState(localOnly);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [podman, setPodman] = useState<PodmanView | null>(null);
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const machine = await api<{ platform: string; arch: string; podman: { installed: boolean; running: boolean } }>("/api/setup/machine", { timeoutMs: 15_000 });
      setPodman({ platform: machine.platform, arch: machine.arch, ...machine.podman });
    } catch (error) {
      setPodman(null);
      setLoadError(error instanceof Error ? error.message : t("setup.computers.checkFailed"));
    }
  }, []);
  const download = useSetupJob(() => void load());
  const machine = useSetupJob(() => void load());
  useEffect(() => {
    if (wantsLocal) void load();
  }, [wantsLocal, load]);
  useEffect(() => {
    if (podman?.installed && podman.running) onReady();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [podman?.installed, podman?.running]);
  return (
    <div className="flex flex-col">
      {!localOnly && <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.computers.intro")}</p>}
      {loadError ? <ErrorBox message={t("setup.computers.checkFailed")} detail={loadError} onRetry={() => void load()} /> : <ComputersView
        podman={podman}
        wantsLocal={wantsLocal}
        download={download.job}
        machine={machine.job}
        onChooseLocal={() => setWantsLocal(true)}
        onLater={onLater}
        onDownload={() => void download.start("podman-download")}
        onCheck={() => void load()}
        onStart={() => void machine.start("podman-machine")}
      />}
      {download.startError && <ErrorBox message={t("setup.computers.downloadFailed")} detail={download.startError} onRetry={() => void download.start("podman-download")} />}
      {machine.startError && <ErrorBox message={t("setup.computers.startFailed")} detail={machine.startError} onRetry={() => void machine.start("podman-machine")} />}
      {!localOnly && <WhatIsThis>
        <p>{t("setup.computers.what")}</p>
      </WhatIsThis>}
    </div>
  );
}
