// The renderer's side of shared/engine-choices.ts: the model picker's rail
// entries (a harness split into one entry per host, each with only its own
// models), the class order inside an entry, and the "name your accounts"
// count Classes & failover and Subscriptions show.
import type { InstanceInfo } from "@/state/store";
import { MODEL_CLASSES, type ModelClass } from "../../shared/engine-tiers";
import { accountsToName, choiceEngineOf, engineChoices, type EngineChoice } from "../../shared/engine-choices";

/** One rail entry: the instance it runs on, with only the models this entry hosts. */
export type RailInstance = InstanceInfo & { railKey: string; railLabel: string; railGroup: EngineChoice["group"] };

/** The picker's providers, in Settings' order: one per engine, and one per
 * host of a harness that reaches several companies. */
export function railInstances(instances: readonly InstanceInfo[]): RailInstance[] {
  const byId = new Map(instances.map((instance) => [instance.instanceId, instance]));
  const choices = engineChoices(instances.map(choiceEngineOf), { keep: new Set(instances.map((instance) => instance.instanceId)) });
  return choices.flatMap((choice) => {
    const instance = byId.get(choice.instanceId);
    if (!instance) return [];
    const split = choices.filter((other) => other.instanceId === choice.instanceId).length > 1 || choice.host !== undefined;
    const own = new Set(choice.models);
    const options = split ? instance.models.options.filter((option) => own.has(option.id)) : instance.models.options;
    const fallback = options.some((option) => option.id === instance.models.default) ? instance.models.default : options[0]?.id ?? instance.models.default;
    return [{ ...instance, models: { ...instance.models, default: fallback, options }, railKey: choice.key, railLabel: choice.label, railGroup: choice.group }];
  });
}

/** The rail entry that holds a bot's model: the one listing it, else the engine's first. */
export function railEntryFor(entries: readonly RailInstance[], instanceId: string, model: string): RailInstance | undefined {
  const mine = entries.filter((entry) => entry.instanceId === instanceId);
  return mine.find((entry) => entry.models.options.some((option) => option.id === model)) ?? mine[0];
}

/** Engine choices for a list of /api/instances rows. */
export function instanceChoices(instances: readonly InstanceInfo[]): EngineChoice[] {
  return engineChoices(instances.map(choiceEngineOf));
}

/** "You have 3 Claude accounts" lines, for providers whose accounts need names. */
export function accountsToNameFor(instances: readonly InstanceInfo[]): Array<{ brand: string; count: number }> {
  return accountsToName(instanceChoices(instances.filter((instance) => !instance.readOnly)));
}

/** Models ordered best class first (Mezcal, Plata, Reposado, Añejo), ungraded
 * last, each class in the engine's own order; with the class each sits in. */
export function modelsByClass<T extends { id: string }>(models: readonly T[], classOf: (id: string) => ModelClass | undefined): Array<{ modelClass?: ModelClass; models: T[] }> {
  const sections: Array<{ modelClass?: ModelClass; models: T[] }> = [...MODEL_CLASSES.map((modelClass) => ({ modelClass, models: [] as T[] })), { models: [] }];
  for (const model of models) {
    const modelClass = classOf(model.id);
    sections[modelClass ? MODEL_CLASSES.indexOf(modelClass) : MODEL_CLASSES.length]!.models.push(model);
  }
  return sections.filter((section) => section.models.length > 0);
}
