// One default for Chibi on every install: Automatic, on Atomic Engine (Auto)
// (ATOMIC_AUTO_RUNG, Erick 2026-11-15), else the Plata class on Claude
// Opus 5 (CHIBI_DEFAULT_RUNG, Erick 2026-11-13). Installs
// had drifted apart, so an update puts every Chibi back on it once per
// CHIBI_DEFAULTS_VERSION, whatever it was set to. What a person changes
// afterwards holds until the version is raised.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ATOMIC_AUTO_RUNG, CHIBI_DEFAULTS_VERSION, CHIBI_DEFAULT_RUNG, type BotTier, type ModelClass } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "../shared/wire.ts";
import { writeFileAtomic } from "./atomic.ts";

/** Where the version last applied on this install is kept. */
export const CHIBI_DEFAULTS_FILE = "chibi-defaults.json";

interface Engine {
  instanceId: string;
  driverKind: string;
  snapshot: { state: string; authenticated?: boolean };
  models: { options: ReadonlyArray<{ id: string }> };
}

/** A graded model in ladder order with the engines that run it (server/engine-tiers.ts ClassedModel). */
interface Graded {
  modelClass: ModelClass;
  runs: ReadonlyArray<{ driverKind: string; model: string }>;
}

/** Where to look when the default model's account is not here: its own
 * class first, then the class below (the nearest score), then above, then
 * the lowest, where graded local models sit. */
const NEAREST_CLASSES: readonly ModelClass[] = ["Plata", "Reposado", "Mezcal", "Añejo"];

/** The model Chibi is put on. Atomic Engine (Auto) when that engine is
 * ready, allowed and lists it; else CHIBI_DEFAULT_RUNG on a ready, allowed
 * account that lists it. An install without one (Gemini through
 * Google Workspace only, ChatGPT only, one API key, a local model) gets the
 * model it does have that grades nearest: `models` in ladder order, class
 * by class. Undefined only when nothing graded is ready; the caller then
 * keeps or picks any working engine, so a bot is never without a model. */
export function chibiDefaultSelection<T extends Engine>(engines: readonly T[], refused: (engine: T) => string | undefined,
  models: readonly Graded[] = []): ModelSelection | undefined {
  const usable = engines.filter((engine) => engine.snapshot.state === "available" && engine.snapshot.authenticated !== false && refused(engine) === undefined);
  const atomic = usable.find((engine) => engine.instanceId === ATOMIC_AUTO_RUNG.engine && engine.models.options.some((option) => option.id === ATOMIC_AUTO_RUNG.model));
  if (atomic) return { instanceId: atomic.instanceId, model: ATOMIC_AUTO_RUNG.model! };
  // Atomic Engine's other models are not Chibi's fallback: they are the engine's own chain.
  const ready = usable.filter((engine) => engine.instanceId !== ATOMIC_AUTO_RUNG.engine);
  const on = (driverKind: string, model: string): ModelSelection | undefined => {
    for (const engine of ready) {
      if (engine.driverKind !== driverKind) continue;
      const option = engine.models.options.find((candidate) => candidate.id.toLowerCase() === model.toLowerCase());
      if (option) return { instanceId: engine.instanceId, model: option.id };
    }
    return undefined;
  };
  const preferred = CHIBI_DEFAULT_RUNG.model ? on(CHIBI_DEFAULT_RUNG.engine, CHIBI_DEFAULT_RUNG.model) : undefined;
  if (preferred) return preferred;
  for (const modelClass of NEAREST_CLASSES) {
    for (const graded of models) {
      if (graded.modelClass !== modelClass) continue;
      for (const run of graded.runs) {
        const selection = on(run.driverKind, run.model);
        if (selection) return selection;
      }
    }
  }
  return undefined;
}

/** config.json's `engineTiers` with one tier back on its defaults: a
 * person's own ladder and class for it dropped, everything else kept (the
 * other tiers, includeFree). Undefined when the tier had neither. */
export function withoutTierEdits(engineTiers: unknown, tier: BotTier): Record<string, unknown> | undefined {
  const part = (value: unknown) => value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const config = part(engineTiers);
  const { [tier]: ladder, ...ladders } = part(config.ladders);
  const { [tier]: tierClass, ...classes } = part(config.classes);
  if (ladder === undefined && tierClass === undefined) return undefined;
  const { classes: _classes, ...rest } = config;
  return { ...rest, ladders, ...(Object.keys(classes).length ? { classes } : {}) };
}

export function appliedChibiDefaults(dataDir: string): number {
  const file = join(dataDir, CHIBI_DEFAULTS_FILE);
  if (!existsSync(file)) return 0;
  try {
    const version = (JSON.parse(readFileSync(file, "utf8")) as { version?: unknown }).version;
    return typeof version === "number" && Number.isInteger(version) ? version : 0;
  } catch {
    return 0;
  }
}

interface ChibiStore {
  builtinChibi(): { id: string; tasks?: ReadonlyArray<{ threadId: string }> } | undefined;
  setEngineTier(botId: string, change: { enginePin?: boolean; modelClass?: null; modelSelection?: ModelSelection }): unknown;
  setThreadEngineClass(botId: string, threadId: string, engineClass: "tier"): unknown;
}

/** Put this install's Chibi on the default, once per version: the
 * Orchestrator tier back on its own class and generated ladder, Chibi on
 * Automatic and (when its account is here) the default model, and every
 * thread of its following it again. True when it applied. */
export async function applyChibiDefaults<T extends Engine>(deps: {
  dataDir: string;
  cfg: { engineTiers?: Record<string, unknown> };
  saveConfig: (patch: { engineTiers: Record<string, unknown> }) => void;
  store: ChibiStore;
  engines: () => Promise<readonly T[]>;
  refused: (engine: T) => string | undefined;
  models: () => readonly Graded[];
}): Promise<boolean> {
  const chibi = deps.store.builtinChibi();
  if (!chibi || appliedChibiDefaults(deps.dataDir) >= CHIBI_DEFAULTS_VERSION) return false;
  const engineTiers = withoutTierEdits(deps.cfg.engineTiers, "orchestrator");
  if (engineTiers) {
    deps.saveConfig({ engineTiers });
    deps.cfg.engineTiers = engineTiers;
  }
  const selection = chibiDefaultSelection(await deps.engines(), deps.refused, deps.models());
  deps.store.setEngineTier(chibi.id, { enginePin: false, modelClass: null, ...(selection ? { modelSelection: selection } : {}) });
  for (const task of chibi.tasks ?? []) deps.store.setThreadEngineClass(chibi.id, task.threadId, "tier");
  writeFileAtomic(join(deps.dataDir, CHIBI_DEFAULTS_FILE), `${JSON.stringify({ version: CHIBI_DEFAULTS_VERSION, appliedAt: new Date().toISOString() })}\n`);
  console.log(`[chibi] put on its default: Automatic, ${selection?.model === ATOMIC_AUTO_RUNG.model ? "Atomic Engine (Auto)" : CHIBI_DEFAULT_RUNG.modelClass}, ${selection ? `${selection.instanceId}/${selection.model}` : "the model it had (no graded model is ready here)"}`);
  return true;
}
