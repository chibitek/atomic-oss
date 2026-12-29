import type { RuntimeEvent } from "../shared/runtime-events.ts";
import type { Store } from "./store.ts";
import { type PersonalGoal } from "./personal-goals.ts";
export type GoalTurnGuard = {token:symbol; personalGoalId?:string; turnId?:string; assistantItems:string[]; discard:boolean; cleanupTimer?:ReturnType<typeof setTimeout>};
interface GoalTurnHost {
  store: Store;
  addGuard(threadId:string, guard:GoalTurnGuard):void;
  removeGuard(threadId:string, guard:GoalTurnGuard):void;
  subscribe(listener:(event:RuntimeEvent)=>void):()=>void;
  ignore(event:RuntimeEvent):boolean;
  busy(botId:string,threadId:string):boolean;
  start(botId:string,text:string,options:{threadId:string;cardContinuation:boolean;trigger?:PersonalGoal["trigger"];onTurnSettled:()=>void;onDispatchError:(message:string)=>void}):Promise<unknown>;
}
export type PersonalGoalRun = ReturnType<typeof personalGoalRun>;
/** A goal as its card and the composer's Goal control show it. */
export function personalGoalRun(goal:PersonalGoal, coordinatorName:string) {
  return { runId: goal.id, goal: goal.objective, status: goal.status,
    coordinatorBotId: goal.botId, coordinatorName,
    turnCount: goal.turnCount, maxTurns: goal.maxTurns, detail: `${goal.detail} Tokens: ${goal.tokensUsed}${goal.tokenBudget === undefined ? "" : `/${goal.tokenBudget}`}.`, startedAt: goal.createdAt,
    ...(goal.godMode ? { godMode: { endsAt: goal.godMode.endsAt, attempts: goal.godMode.attempts, log: goal.godMode.log.slice(-100) } } : {}) };
}
export function updatePersonalGoalReceipt(goal:PersonalGoal,store:Store) {
  if (!store.taskByThread(goal.botId, goal.threadId)) return;
  const goalRun = personalGoalRun(goal, store.bot(goal.botId)?.name ?? "Bot");
  if (goal.receiptMessageId) store.patchMessage(goal.threadId, goal.receiptMessageId, {goalRun});
  else goal.receiptMessageId = store.appendMessage(goal.threadId, {role:"bot", kind:"goal.run", goalRun}).id;
}
export async function runPersonalGoalTurn(goal: PersonalGoal, host: GoalTurnHost) {
  const guard: GoalTurnGuard = {token:Symbol("personal-goal"), personalGoalId:goal.id, assistantItems:[], discard:false};
  let ok = false, tools = 0, measured = false, completed = false;
  let tokens: number | undefined;
  const before = host.store.taskByThread(goal.botId, goal.threadId)?.usage;
  const beforeTokens = (before?.input ?? 0) + (before?.output ?? 0);
  host.addGuard(goal.threadId,guard);
  const unsub = host.subscribe((event: RuntimeEvent) => {
    if (event.threadId !== goal.threadId || host.ignore(event)) return;
    if (guard.turnId && event.turnId && guard.turnId !== event.turnId) return;
    if (event.type === "item.completed" && event.itemType === "tool") tools++;
    if (event.type === "thread.token-usage.updated") measured = true;
    if (event.type === "turn.completed") {
      completed = true; ok = event.ok; measured ||= event.usage !== undefined;
      const usage = host.store.taskByThread(goal.botId,goal.threadId)?.usage;
      if (measured) tokens = Math.max(0,(usage?.input ?? 0) + (usage?.output ?? 0) - beforeTokens);
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      void host.start(goal.botId, goal.turnCount === 1 ? goal.objective : "Continue the active goal.", {
        threadId:goal.threadId, cardContinuation:true, trigger:goal.trigger,
        onTurnSettled: () => setImmediate(resolve), onDispatchError: reject,
      }).catch(reject);
    });
    // The terminal event precedes digest/screen resource release. Never overlap those claims.
    const deadline = Date.now() + 30_000;
    while (host.busy(goal.botId,goal.threadId) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve,25));
    if (host.busy(goal.botId,goal.threadId)) throw new Error("Turn is still settling");
    return {ok, text:guard.assistantItems.join("\n"), tools, tokens};
  } finally {
    unsub();
    // Before a provider id exists, direct-turn admission owns late setup events.
    // Keeping an unbound guard here would swallow an unrelated later turn.
    if (completed || !guard.turnId) host.removeGuard(goal.threadId,guard);
    else {
      guard.discard = true;
      guard.cleanupTimer = setTimeout(() => host.removeGuard(goal.threadId,guard),5 * 60_000);
      guard.cleanupTimer.unref();
    }
  }
}


export function addGoalGuard(groupGoalCoordinatorTurns: Map<string, Set<GoalTurnGuard>>, threadId: string, turn: GoalTurnGuard): void {
  const turns = groupGoalCoordinatorTurns.get(threadId) ?? new Set<GoalTurnGuard>();
  turns.add(turn);
  groupGoalCoordinatorTurns.set(threadId, turns);
}

export function removeGoalGuard(groupGoalCoordinatorTurns: Map<string, Set<GoalTurnGuard>>, threadId: string, turn: GoalTurnGuard): void {
  if (turn.cleanupTimer) clearTimeout(turn.cleanupTimer);
  const turns = groupGoalCoordinatorTurns.get(threadId);
  turns?.delete(turn);
  if (turns?.size === 0) groupGoalCoordinatorTurns.delete(threadId);
}

export function hasUnboundGoalGuard(groupGoalCoordinatorTurns: Map<string, Set<GoalTurnGuard>>, threadId: string): boolean {
  return [...(groupGoalCoordinatorTurns.get(threadId) ?? [])]
    .some((turn) => turn.discard && !turn.turnId);
}

/** Match private coordinator output to one provider turn, never merely to a
 * reusable room thread. Most adapters emit turn.started before sendTurn
 * resolves, so the first stable event may bind an otherwise pending guard. */
export function goalGuardForEvent(groupGoalCoordinatorTurns: Map<string, Set<GoalTurnGuard>>, retireProviderTurn:(id:string)=>void, event: RuntimeEvent): GoalTurnGuard | undefined {
  const turns = groupGoalCoordinatorTurns.get(event.threadId);
  if (!turns?.size) return undefined;
  const candidates = [...turns];
  if (event.turnId) {
    const exact = candidates.find((turn) => turn.turnId === event.turnId);
    if (exact) return exact;
    // Until an interrupted handshake returns its own id, no new id can be
    // attributed safely. The stall fallback keeps this thread unavailable in
    // that narrow window; private text is suppressed below until sendTurn's
    // result binds the old guard or its bounded expiry releases ownership.
    const unboundDiscarded = candidates.filter((turn) => turn.discard && !turn.turnId);
    if (unboundDiscarded.length > 0) {
      // The ownership fallback below keeps a lone abandoned handshake's
      // thread closed, so its first eventual id can safely bind here. More
      // than one unbound candidate is genuinely ambiguous and stays gated.
      if (candidates.length === 1) {
        unboundDiscarded[0]!.turnId = event.turnId;
        // This event is the first stable identity for an already-abandoned
        // provider turn. Tombstone it immediately so this event and every
        // later completion/request cannot settle a replacement on the same
        // room thread.
        retireProviderTurn(event.turnId);
        return unboundDiscarded[0];
      }
      return undefined;
    }
    const pending = candidates.findLast((turn) => !turn.turnId && !turn.discard);
    if (pending && !pending.turnId) {
      pending.turnId = event.turnId;
      return pending;
    }
    return undefined;
  }
  // Turn-scoped events normally carry an id. If an adapter omits it, fail
  // closed for private text; with multiple overlapping guards there is no
  // safe way to attribute a completion, so leave cleanup to the bounded timer.
  return candidates.length === 1 ? candidates[0] : undefined;
}
