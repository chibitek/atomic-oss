// Install or open Ollama from Settings > Local models on every OS, through the
// setup wizard's own ollama-install / ollama-start jobs (server/routes/setup.ts),
// so there is one install path.
import { t } from "@/lib/i18n";
import { ErrorBox, jobErrorText, ProgressBar, useSetupJob } from "./setup/parts";

export function OllamaSetupButton({ state, onDone }: { state: "missing" | "stopped"; onDone: () => void }) {
  const { job, start } = useSetupJob(onDone);
  if (job?.state === "running") {
    return <div className="basis-full"><ProgressBar label={t(job.kind === "ollama-start" ? "setup.localAi.phase.starting" : "setup.localAi.phase.installing")} received={job.received} total={job.total} /></div>;
  }
  return (
    <>
      <button type="button" onClick={() => void start(state === "missing" ? "ollama-install" : "ollama-start")} className="text-[12px] font-medium text-accent hover:underline">
        {t(state === "missing" ? "setup.localAi.installOllama" : "setup.localAi.openOllama")}
      </button>
      {job?.state === "failed" && <div className="basis-full"><ErrorBox message={jobErrorText(job)} detail={job.detail} /></div>}
    </>
  );
}
