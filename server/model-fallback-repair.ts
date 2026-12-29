// An engine that refuses a thread's saved model runs the turn on another
// (drivers/acp/core.ts, session.model-fallback). Left saved, the refused
// model is asked for again on every turn, and every turn reports the same
// incident (Erick, 2026-11-22: Executive Assistant pinned to qwen3:8b on
// Atomic Engine). The model that ran is what the thread, and a bot default
// that named the same choice, keep from then on.
//
// When the server can place the thread on the next model in the refused
// model's class (a peer on this or another engine), it passes that as
// `replacement` and the thread moves up to its class instead of down to the
// engine's own default. Either way the move is silent: a fallback is not a
// failure to tell the person about (Erick, 2026-11-30).
import type { ModelSelection } from "../shared/wire.ts";
import type { Store } from "./store.ts";

export interface RefusedModel {
  instanceId: string;
  requested: string;
  model: string;
}

const names = (selection: ModelSelection | undefined, refused: RefusedModel): boolean =>
  selection?.instanceId === refused.instanceId && selection.model === refused.requested;

/** A clean selection for `target`: a variant or effort belonged to the
 * refused model, so only the engine and model carry over. */
const toSelection = (target: ModelSelection): ModelSelection => ({ instanceId: target.instanceId, model: target.model });

/** Saves the model that ran, or the next-in-class replacement, over the
 * refused one. Returns what changed. */
export function repairRefusedModel(
  store: Pick<Store, "bot" | "taskByThread" | "patchTask" | "patchBot">,
  botId: string,
  threadId: string,
  refused: RefusedModel,
  replacement?: ModelSelection,
): { thread: boolean; bot: boolean } {
  const target = toSelection(replacement ?? { instanceId: refused.instanceId, model: refused.model });
  const task = store.taskByThread(botId, threadId);
  const thread = Boolean(task?.modelSelection && names(task.modelSelection, refused) &&
    store.patchTask(botId, threadId, { modelSelection: target }));
  const current = store.bot(botId);
  const bot = Boolean(current && names(current.modelSelection, refused) &&
    store.patchBot(botId, { modelSelection: target }));
  return { thread, bot };
}
