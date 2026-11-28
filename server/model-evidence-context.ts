export { ModelEvidenceLedger } from "./model-evidence.ts";
// Snapshot the same class choices the model picker displays before routing mutates the task.
import { threadEngineMode, type BotClassChoices, type ModelClass } from "../shared/engine-tiers.ts";
import type { ModelSelection } from "./contracts.ts";
import type { Store, BotRecord } from "./store.ts";
import type { ProviderRegistry } from "./harness/registry.ts";
import type { ModelExpectation } from "../shared/model-evidence.ts";
/** A pinned or hand-picked engine passed over at start (resting, signed
 * out, not installed) is a fallback hop like a mid-turn switch, so the
 * evidence counts it and the stand-in is never read as the thread's own.
 * A tier's ladder pick (persist) re-points the thread: its own choice. */
export function standInReason(failover: unknown, choice: { selection: ModelSelection; persist: boolean } | undefined, own: ModelSelection | undefined): string | undefined {
  return !failover && choice && !choice.persist && own && choice.selection.instanceId !== own.instanceId ? "own engine unavailable at start" : undefined;
}
export function createModelExpectation(context: {
  store: Store; registry: ProviderRegistry;
  turnEngineOverrides: Map<string, ModelSelection>; roomTurnSelections: Map<string, ModelSelection>;
  speakerBot: (threadId: string) => string | undefined;
  enginePlan: (profile: BotRecord, threadId: string) => { modelClass: ModelClass };
  botClassChoices: (profile: BotRecord, threadId: string) => BotClassChoices;
}) {
  return (threadId: string, instanceId?: string, provider?: string): ModelExpectation | null => {
    const profile = context.store.botByThread(threadId) ?? context.store.bot(context.speakerBot(threadId) ?? "");
    if (!profile) return null;
    const task = context.store.taskByThread(profile.id, threadId);
    const selection = context.turnEngineOverrides.get(threadId) ?? context.roomTurnSelections.get(threadId) ?? task?.modelSelection ?? profile.modelSelection;
    const modelClass = context.enginePlan(profile, threadId).modelClass;
    const mode = threadEngineMode(profile, task ?? {});
    const preview = mode.kind === "pinned" ? undefined : context.botClassChoices(profile, threadId).options.find(option => option.modelClass === modelClass);
    return { botId: profile.id, threadId, label: `${mode.kind === "tier" ? "Automatic: " : ""}${modelClass} · ${preview?.label ?? selection.model}`, modelClass,
      model: preview?.selection?.model ?? selection.model, requestedModel: selection.model,
      instanceId: instanceId ?? selection.instanceId, provider: provider ?? context.registry.get(selection.instanceId)?.driverKind ?? "unknown" };
  };
}
