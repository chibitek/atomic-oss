// An engine that refuses a thread's saved model runs the turn on another
// (drivers/acp/core.ts, session.model-fallback). Left saved, the refused
// model is asked for again on every turn, and every turn reports the same
// incident (Erick, 2026-11-22: Executive Assistant pinned to qwen3:8b on
// Atomic Engine). The model that ran is what the thread, and a bot default
// that named the same choice, keep from then on.
import type { ModelSelection } from "../shared/wire.ts";
import type { Store } from "./store.ts";

export interface RefusedModel {
  instanceId: string;
  requested: string;
  model: string;
}

const names = (selection: ModelSelection | undefined, refused: RefusedModel): boolean =>
  selection?.instanceId === refused.instanceId && selection.model === refused.requested;

const replaced = (selection: ModelSelection, model: string): ModelSelection => {
  // A variant or effort belonged to the refused model.
  const { variant: _variant, effort: _effort, ...rest } = selection;
  return { ...rest, model };
};

/** Saves the model that ran over the refused one. Returns what changed. */
export function repairRefusedModel(
  store: Pick<Store, "bot" | "taskByThread" | "patchTask" | "patchBot">,
  botId: string,
  threadId: string,
  refused: RefusedModel,
): { thread: boolean; bot: boolean } {
  const task = store.taskByThread(botId, threadId);
  const thread = Boolean(task?.modelSelection && names(task.modelSelection, refused) &&
    store.patchTask(botId, threadId, { modelSelection: replaced(task.modelSelection, refused.model) }));
  const current = store.bot(botId);
  const bot = Boolean(current && names(current.modelSelection, refused) &&
    store.patchBot(botId, { modelSelection: replaced(current.modelSelection, refused.model) }));
  return { thread, bot };
}

/** The thread's one line about it. */
export function refusedModelLine(refused: Pick<RefusedModel, "requested" | "model">): string {
  return `this engine cannot run ${refused.requested}: this thread now uses ${refused.model}`;
}
