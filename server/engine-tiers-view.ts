// The Settings view of engine tiers (docs/chibitek/engine-tiers.md): every
// tier's ladder with health and rest, the installed engines, rest history,
// pay-per-use episodes and the "Include free models in Auto" setting.
import { BOT_TIERS, DEFAULT_LADDERS, DEFAULT_TIER_CLASSES, type EngineRestRecord, type EngineRestState, type EngineTierEngine,
  type EngineTierRung, type EngineTiersView, type LadderEntry, type PayPerUseEpisode } from "../shared/engine-tiers.ts";
import { connectionRunOutPolicy } from "./connection-cap-failover.ts";
import { engineHealth, engineTierClasses, engineTierLadders, engineTiersIncludeFree, keyBased, matchesEngine, type Ladders } from "./engine-tiers.ts";
import { perTokenModel, type EngineCandidate } from "./harness-import/engine-policy.ts";

const DRIVER_NAMES: Record<string, string> = {
  "atomic-engine": "Atomic Engine", claudeAgent: "Claude", codex: "Codex", cursorAgent: "Cursor", kimiAgent: "Kimi",
  grokAgent: "Grok", vibeAgent: "Mistral Vibe", antigravityAgent: "Gemini (Antigravity)", qwenAgent: "Qwen (local)", opencodeGo: "OpenCode",
  hermesAgent: "Hermes", ollamaCloud: "Ollama Cloud", mistral: "Mistral", "openai-compat": "OpenAI-compatible endpoint",
  appleIntelligence: "Apple Intelligence (on this Mac)",
};

/** What Settings needs from the resting store. */
export interface EngineRestView {
  rest(candidate: EngineCandidate): EngineRestState | undefined;
  history(): Array<Omit<EngineRestRecord, "label">>;
  /** Pay-per-use episodes (server/pay-per-use.ts), newest first. */
  payPerUse?(): PayPerUseEpisode[];
}

/** The Settings view: every tier's ladder with each rung's health and rest,
 * the installed engines a person may add, and the recent rest history. */
export function engineTiersView(engineTiers: unknown, candidates: readonly EngineCandidate[], rests?: EngineRestView,
  defaults: Ladders = DEFAULT_LADDERS): EngineTiersView {
  const ladders = engineTierLadders(engineTiers, defaults);
  const classes = engineTierClasses(engineTiers);
  const restOf = (candidate: EngineCandidate) => {
    const rest = rests?.rest(candidate);
    return rest ? { rest } : {};
  };
  const engines: EngineTierEngine[] = candidates.filter((candidate) => candidate.driverKind !== "boxAgent").map((candidate) => ({
    instanceId: candidate.instanceId, driverKind: candidate.driverKind, label: candidate.displayName,
    health: engineHealth(candidate), paid: keyBased(candidate),
    models: [...new Map([candidate.models.default, ...candidate.models.options.map((option) => option.id)].filter(Boolean).map((id) => {
      const option = candidate.models.options.find((item) => item.id === id);
      return [id, { id, label: option?.label || id, paid: perTokenModel(candidate, id) }];
    })).values()],
    ...(candidate.models.default ? { defaultModel: candidate.models.default } : {}), ...restOf(candidate),
  }));
  const rung = (entry: LadderEntry): EngineTierRung => {
    const matching = candidates.filter((candidate) => matchesEngine(entry, candidate));
    const best = matching.find((candidate) => engineHealth(candidate) === "ready" && !rests?.rest(candidate)) ??
      matching.find((candidate) => engineHealth(candidate) === "ready") ?? matching[0];
    const name = best?.displayName ?? DRIVER_NAMES[entry.engine] ?? entry.engine;
    return { ...entry, label: entry.model ? `${name} (${entry.model})` : name, ...(best ? { instanceId: best.instanceId } : {}),
      health: best ? engineHealth(best) : "unavailable", paid: best ? keyBased(best) : false, ...(best ? restOf(best) : {}) };
  };
  const label = (instanceId: string) => candidates.find((candidate) => candidate.instanceId === instanceId)?.displayName ?? instanceId;
  return {
    tiers: BOT_TIERS.map((tier) => ({ tier, modelClass: classes[tier], classCustom: classes[tier] !== DEFAULT_TIER_CLASSES[tier],
      ladder: ladders[tier].map(rung), custom: JSON.stringify(ladders[tier]) !== JSON.stringify(defaults[tier]) })),
    engines,
    ...(engineTiersIncludeFree(engineTiers) ? { includeFree: true } : {}),
    connectionRunOut: connectionRunOutPolicy(engineTiers),
    ...(rests?.payPerUse ? { payPerUse: rests.payPerUse() } : {}),
    ...(rests ? { restHistory: rests.history().map((record) => ({ ...record,
      label: record.scope ? `${label(record.instanceId)} (${record.scope})` : label(record.instanceId) })) } : {}),
  };
}
