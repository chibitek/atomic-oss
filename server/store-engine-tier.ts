import { botEngineMode, engineModeFields, type BotTier, type EngineMode, type ModelClass } from "../shared/engine-tiers.ts";
import { BUILTIN_CHIBI } from "./builtin-chibi.ts";
import { botTier } from "./engine-tiers.ts";
import type { ModelSelection } from "./contracts.ts";
import type { BotRecord, TaskRecord } from "./store.ts";

export interface EngineTierChange {
  tier?: BotTier;
  enginePin?: boolean;
  modelClass?: ModelClass | null;
  modelSelection?: ModelSelection;
  /** Threads that keep the model they are on, whatever the bot changes to. */
  keepThreads?: readonly string[];
  followThread?: string;
  followThreads?: readonly string[];
}

/** Persist first, then update existing record references without losing explicit thread picks. */
export function applyEngineTier(bot: BotRecord, change: EngineTierChange, busy: (threadId: string) => boolean, save: (next: BotRecord) => void): void {
    const tier = bot.builtin === BUILTIN_CHIBI ? "orchestrator" : change.tier ?? botTier(bot);
    const mode: EngineMode = change.modelClass ? { kind: "class", modelClass: change.modelClass }
      : (change.enginePin ?? (change.modelClass === null ? false : undefined)) === undefined ? botEngineMode(bot)
        : change.enginePin === true ? { kind: "pinned" } : { kind: "tier" };
    const fields = engineModeFields(mode);
    const enginePin = fields.enginePin === true;
    const previous = bot.modelSelection;
    const follows = (task: TaskRecord) => task.modelSelection !== undefined &&
      task.modelSelection.instanceId === previous.instanceId && task.modelSelection.model === previous.model;
    const everyThread = !enginePin && (change.modelClass !== undefined || change.enginePin === false);
    const tasks = (bot.tasks ?? []).map((task) => {
      if (task.threadId === change.followThread || change.followThreads?.includes(task.threadId) || (everyThread && !task.modelPicked && !change.keepThreads?.includes(task.threadId))) {
        const { engineClass: _engineClass, modelPicked: _modelPicked, ...followed } = task;
        return { ...followed, modelAuto: true as const };
      }
      if (enginePin || task.modelAuto || task.modelPicked || busy(task.threadId) || !follows(task)) return task;
      return { ...task, modelAuto: true as const };
    });
    const { enginePin: _pin, modelClass: _class, ...rest } = bot;
    const next: BotRecord = { ...rest, tier, ...fields, tasks,
      ...(change.modelSelection ? { modelSelection: structuredClone(change.modelSelection) } : {}) };
    save(next);
    bot.tasks?.forEach((task, index) => {
      Object.assign(task, tasks[index]);
      if (!tasks[index].engineClass) delete task.engineClass;
      if (!tasks[index].modelPicked) delete task.modelPicked;
    });
    bot.tier = tier;
    if (enginePin) bot.enginePin = true;
    else delete bot.enginePin;
    if (fields.modelClass) bot.modelClass = fields.modelClass;
    else delete bot.modelClass;
    if (change.modelSelection) bot.modelSelection = structuredClone(change.modelSelection);
}
