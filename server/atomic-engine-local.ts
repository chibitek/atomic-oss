// Local model servers on Atomic Engine's automatic chain (Erick, 2026-11-15):
// when Ollama, LM Studio, oMLX, EXO or Unsloth is running on this computer,
// Atomic Engine may use it after every subscription and before Atomic's
// pay-per-use notice. Atomic already probes those hosts for the engine's
// model list (customAcpModels, server/drivers/local-inject.ts); the last
// probe is kept here, and each host that answered becomes one `local`
// account at the end of the engine's manifest (server/atomic-engine-accounts.ts).
//
// One model per host: one it has loaded, else the first it lists. An Ollama
// `:cloud` model is the Ollama Cloud plan, not a local model, and is left to
// that subscription.
import { isOllamaCloudModel } from "../shared/local-models.ts";
import { decodeInjectId, localHost, type LocalHost } from "./drivers/local-inject.ts";

export interface LocalPick {
  host: LocalHost;
  model: string;
}

let remembered: LocalPick[] = [];

/** The local servers' best model each, from catalog rows (`host::model`). */
export function localPicks(options: ReadonlyArray<{ id: string; loaded?: boolean }>): LocalPick[] {
  const byHost = new Map<string, { host: LocalHost; model: string; loaded: boolean }>();
  const seenUrls = new Set<string>();
  for (const option of options) {
    const inject = decodeInjectId(option.id);
    const host = inject ? localHost(inject.host) : undefined;
    if (!inject || !host || isOllamaCloudModel(inject.model)) continue;
    const current = byHost.get(host.id);
    if (current && (current.loaded || !option.loaded)) continue;
    // Two ids for one server (ollama / local_ollama) are one host.
    if (!current && seenUrls.has(host.baseUrl)) continue;
    seenUrls.add(host.baseUrl);
    byHost.set(host.id, { host, model: inject.model, loaded: option.loaded === true });
  }
  return [...byHost.values()].map(({ host, model }) => ({ host, model }));
}

/** Keep the latest probe's picks; called each time the engine's models are listed. */
export function rememberLocalModels(options: ReadonlyArray<{ id: string; loaded?: boolean }>): void {
  remembered = localPicks(options);
}

export function rememberedLocalModels(): LocalPick[] {
  return remembered;
}
