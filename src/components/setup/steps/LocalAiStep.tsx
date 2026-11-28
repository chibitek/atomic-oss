// Step 5 (optional): free local AI. Find Ollama; if it is missing, offer to
// install the official app (after a click, with progress). Then recommend
// ONE model for this computer (shared/local-models.ts recommendLocalModel):
// Gemma 4 on Apple silicon with 16 GB or more, a smaller Gemma 4 as an
// option from 8 GB (same tiers on Windows and Linux), nothing on Intel Macs. The size is shown before anything
// downloads, and the download has a progress bar and Cancel.
//
// Windows and Linux use the same step: the server installs the official
// Ollama build for each OS (server/app-installers.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { Cpu, Download, RefreshCw } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { api, useStore } from "@/state/store";
import type { LocalModelRecommendation } from "../../../../shared/local-models";
import { readPullStream, type LocalModelsListing } from "../../LocalModelsSettings";
import { DoneLine, ErrorBox, jobErrorText, primaryButton, ProgressBar, secondaryButton, ShowDetails, useSetupJob, WhatIsThis, type SetupJobView } from "../parts";

export interface MachineView {
  platform: string;
  arch: string;
  memoryBytes: number;
  ollama: "running" | "stopped" | "missing";
  localModel: LocalModelRecommendation;
}

export interface PullView {
  received?: number;
  total?: number;
  error?: string;
  cancelled?: boolean;
}


export function LocalAiView({
  machine,
  backupFor = null,
  appleIntelligence = false,
  installed,
  tools,
  ollamaJob,
  pull,
  onInstallOllama,
  onStartOllama,
  onCheck,
  onDownload,
  onCancelDownload,
}: {
  machine: MachineView | null;
  /** The plan local AI backs up when it hits its limit (Gemini for Workspace staff). */
  backupFor?: string | null;
  /** Apple Intelligence is on this Mac and working, a second free backup. */
  appleIntelligence?: boolean;
  /** The recommended model is already on this Mac. */
  installed: boolean;
  /** From Ollama's /api/show; false means the model is for chat-style work. */
  tools: boolean | null;
  ollamaJob: SetupJobView | null;
  pull: PullView | null;
  onInstallOllama: () => void;
  /** Open the Ollama app that is installed but not running. */
  onStartOllama: () => void;
  onCheck: () => void;
  onDownload: () => void;
  onCancelDownload: () => void;
}) {
  if (!machine) return <ProgressBar label={t("setup.localAi.checking")} />;
  const extras = (
    <>
      {backupFor && <p className="mt-3 text-[13px] leading-relaxed text-ink">{t("setup.localAi.backupFor", { plan: backupFor })}</p>}
      {appleIntelligence && machine.platform === "darwin" && <p className="mt-2 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.localAi.appleIntelligence")}</p>}
    </>
  );
  const pick = machine.localModel;
  const gb = Math.round(machine.memoryBytes / 1024 ** 3);

  if (pick.kind === "none") {
    return (
      <>
      {extras}
      <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5">
        <span className="inline-flex rounded-full bg-raised px-2 py-0.5 text-[11px] font-medium text-ink-secondary">{t("setup.optional")}</span>
        <p className="mt-2 text-[13px] leading-relaxed text-ink">
          {pick.reason === "intel" ? t("setup.localAi.intel") : t("setup.localAi.lowMemory", { gb })}
        </p>
      </div>
      </>
    );
  }

  const installing = ollamaJob?.state === "running";
  const model = pick.model;
  const pulling = pull && pull.error === undefined && !pull.cancelled && !(pull.total && pull.received === pull.total);
  return (
    <>
    {extras}
    <div className="mt-4 space-y-3">
      <div className="rounded-xl border border-hairline/40 bg-card p-3.5" data-ollama={machine.ollama}>
        <div className="text-[12px] font-semibold uppercase tracking-wide text-ink-secondary">{t("setup.localAi.ollamaTitle")}</div>
        {machine.ollama === "running" && <DoneLine>{t("setup.localAi.ollamaReady")}</DoneLine>}
        {machine.ollama === "stopped" && ollamaJob?.state !== "running" && (
          <>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink">{t("setup.localAi.ollamaStopped")}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={onStartOllama} className={primaryButton}>
                {t("setup.localAi.openOllama")}
              </button>
              <button type="button" onClick={onCheck} className={secondaryButton}>
                <RefreshCw size={13} aria-hidden="true" />
                {t("common.checkAgain")}
              </button>
            </div>
            {ollamaJob?.kind === "ollama-start" && ollamaJob.state === "failed" && <ErrorBox message={jobErrorText(ollamaJob)} detail={ollamaJob.detail} onRetry={onStartOllama} />}
          </>
        )}
        {machine.ollama === "missing" && !installing && ollamaJob?.state !== "failed" && (
          <>
            <p className="mt-1.5 text-[13px] leading-relaxed text-ink">{t("setup.localAi.ollamaMissing")}</p>
            <button type="button" onClick={onInstallOllama} className={cn(primaryButton, "mt-3 w-full")}>
              <Download size={14} aria-hidden="true" />
              {t("setup.localAi.installOllama")}
            </button>
            <p className="mt-1.5 text-center text-[11px] text-ink-secondary">{t("setup.localAi.installOllamaNote")}</p>
          </>
        )}
        {installing && (
          <>
            <ProgressBar
              label={t(ollamaJob.kind === "ollama-start" ? "setup.localAi.phase.starting" : ollamaJob.phase === "downloading" ? "setup.localAi.phase.downloading" : ollamaJob.phase === "verifying" ? "setup.localAi.phase.verifying" : ollamaJob.phase === "starting" ? "setup.localAi.phase.starting" : "setup.localAi.phase.installing")}
              received={ollamaJob.received}
              total={ollamaJob.total}
            />
            <ShowDetails detail={ollamaJob.detail} />
          </>
        )}
        {machine.ollama === "missing" && ollamaJob?.state === "failed" && <ErrorBox message={jobErrorText(ollamaJob)} detail={ollamaJob.detail} onRetry={onInstallOllama} />}
      </div>

      <div className={cn("rounded-xl border border-hairline/40 bg-card p-3.5", machine.ollama !== "running" && "opacity-60")} data-model={model.tag}>
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-inset text-ink-secondary">
            <Cpu size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <p className="text-[13.5px] font-semibold text-ink">
              {pick.kind === "default" ? t("setup.localAi.recommendDefault", { gb }) : t("setup.localAi.recommendOptional", { gb })}
            </p>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">
              {t(pick.kind === "default" ? "setup.localAi.modelLine" : "setup.localAi.modelLineLight", { name: model.label, size: String(model.sizeGb) })}
            </p>
          </div>
        </div>
        {installed ? (
          <>
            <DoneLine>{t("setup.localAi.modelReady", { name: model.label })}</DoneLine>
            {tools === false && <p className="mt-1.5 text-[12px] text-ink-secondary">{t("setup.localAi.chatOnly")}</p>}
          </>
        ) : pulling ? (
          <>
            <ProgressBar label={t("setup.localAi.downloadingModel", { name: model.label })} received={pull.received} total={pull.total} />
            <button type="button" onClick={onCancelDownload} className={cn(secondaryButton, "mt-2")}>
              {t("common.cancel")}
            </button>
          </>
        ) : (
          <>
            <button type="button" disabled={machine.ollama !== "running"} onClick={onDownload} className={cn(pick.kind === "default" ? primaryButton : secondaryButton, "mt-3 w-full")}>
              <Download size={14} aria-hidden="true" />
              {t("setup.localAi.download", { name: model.label, size: String(model.sizeGb) })}
            </button>
            {pull?.cancelled && <p className="mt-1.5 text-[12px] text-ink-secondary">{t("setup.localAi.cancelled")}</p>}
            {pull?.error && <ErrorBox message={t("setup.localAi.pullFailed")} detail={pull.error} onRetry={onDownload} />}
          </>
        )}
      </div>
    </div>
    </>
  );
}

export function LocalAiStep({ onReady, backupFor = null }: { onReady: () => void; backupFor?: string | null }) {
  const { state, refreshInstances } = useStore();
  const appleIntelligence = state.instances.some((instance) => instance.driverKind === "appleIntelligence" && instance.snapshot.state === "available");
  const [machine, setMachine] = useState<MachineView | null>(null);
  const [listing, setListing] = useState<LocalModelsListing | null>(null);
  const [tools, setTools] = useState<boolean | null>(null);
  const [pull, setPull] = useState<PullView | null>(null);
  const abort = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    const [nextMachine, nextListing] = await Promise.all([
      api<MachineView>("/api/setup/machine", { timeoutMs: 15_000 }).catch(() => null),
      api<LocalModelsListing>("/api/local-models", { timeoutMs: 15_000 }).catch(() => null),
    ]);
    if (nextMachine) setMachine(nextMachine);
    setListing(nextListing);
  }, []);
  useEffect(() => {
    void load();
    return () => abort.current?.abort();
  }, [load]);

  const ollamaJob = useSetupJob(() => void load());
  const tag = machine && machine.localModel.kind !== "none" ? machine.localModel.model.tag : null;
  const installed = Boolean(tag && listing?.ollama.models.some((model) => model.name === tag));

  useEffect(() => {
    if (!installed || !tag) return;
    onReady();
    void api<{ tools: boolean }>(`/api/setup/model-capabilities?name=${encodeURIComponent(tag)}`, { timeoutMs: 10_000 })
      .then((result) => setTools(result.tools))
      .catch(() => setTools(null));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installed, tag]);

  const download = async () => {
    if (!tag) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setPull({});
    try {
      const response = await fetch("/api/local-models/pull", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: tag }),
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        const body = await response.json().catch(() => ({}) as { error?: string });
        setPull({ error: body.error ?? `${response.status}` });
        return;
      }
      let failed: string | undefined;
      await readPullStream(response.body, (event) => {
        if (typeof event.error === "string") failed = event.error;
        else if (typeof event.total === "number") setPull({ total: event.total, received: typeof event.completed === "number" ? event.completed : 0 });
      });
      if (failed) setPull({ error: failed });
      else {
        setPull(null);
        await load();
        await refreshInstances().catch(() => {});
      }
    } catch (error) {
      if (controller.signal.aborted) setPull({ cancelled: true });
      else setPull({ error: error instanceof Error ? error.message : String(error) });
    }
  };

  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.localAi.intro")}</p>
      <LocalAiView
        backupFor={backupFor}
        appleIntelligence={appleIntelligence}
        machine={machine && listing ? { ...machine, ollama: listing.ollama.state } : machine}
        installed={installed}
        tools={tools}
        ollamaJob={ollamaJob.job}
        pull={pull}
        onInstallOllama={() => void ollamaJob.start("ollama-install")}
        onStartOllama={() => void ollamaJob.start("ollama-start")}
        onCheck={() => void load()}
        onDownload={() => void download()}
        onCancelDownload={() => abort.current?.abort()}
      />
      <WhatIsThis>
        <p>{t("setup.localAi.what1")}</p>
        <p>{t("setup.localAi.what2")}</p>
      </WhatIsThis>
    </div>
  );
}
