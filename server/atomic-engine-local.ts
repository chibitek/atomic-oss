// Local model servers on Atomic Engine's automatic chain (Erick, 2026-11-15):
// when Ollama, LM Studio, oMLX, EXO or Unsloth is running on this computer,
// Atomic Engine may use it after every subscription and before Atomic's
// pay-per-use notice. Atomic already probes those hosts for the engine's
// model list (customAcpModels, server/drivers/local-inject.ts); the last
// probe is kept here, and each host that answered becomes one `local`
// account at the end of the engine's manifest (server/atomic-engine-accounts.ts).
//
// One model per host, chosen by the local-model picker (the largest that fits
// this computer's memory). An Ollama `:cloud` model is the Ollama Cloud plan,
// not a local model, and is left to that subscription (discovery drops it).
import { decodeInjectId, localHost, type LocalHost } from "./drivers/local-inject.ts";
import { machineMemory, type MemoryInfo } from "./local-model-memory.ts";
import { localModelSettings } from "./local-model-settings.ts";
import { chooseLocalModel, type LocalModel } from "./local-models-mode.ts";

export interface LocalPick {
  host: LocalHost;
  model: string;
}

let remembered: LocalModel[] = [];

/** The local servers' best model each: the picker's choice among the models
 * that server lists (server/local-models-mode.ts), not whichever it lists first. */
export function localPicks(models: readonly LocalModel[], memory: MemoryInfo, runsOtherServices: boolean): LocalPick[] {
  const picks: LocalPick[] = [];
  const seenUrls = new Set<string>();
  for (const hostId of new Set(models.map((model) => decodeInjectId(model.id)?.host))) {
    const host = hostId ? localHost(hostId) : undefined;
    if (!host || seenUrls.has(host.baseUrl)) continue; // Two ids for one server (ollama / local_ollama) are one host.
    const choice = chooseLocalModel({ models: models.filter((model) => decodeInjectId(model.id)?.host === hostId), tier: "routine",
      needs: { tools: true, vision: false }, memory, runsOtherServices });
    const model = decodeInjectId(choice.id)?.model;
    if (!model) continue;
    seenUrls.add(host.baseUrl);
    picks.push({ host, model });
  }
  return picks;
}

/** Keep the latest read of the local servers; called each time the engine's models are listed. */
export function rememberLocalModels(models: readonly LocalModel[]): void {
  remembered = [...models];
}

/** The picks now: memory pressure is read each time, so a pick follows it. */
export function rememberedLocalModels(memory: MemoryInfo = machineMemory()): LocalPick[] {
  return localPicks(remembered, memory, localModelSettings.runsOtherServices);
}
