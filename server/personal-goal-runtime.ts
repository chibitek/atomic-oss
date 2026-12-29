import type { UsageTrigger } from "./usage-ledger.ts";
import type { Store, Message } from "./store.ts";
import { GOAL_HELP, type GoalCommand } from "../shared/personal-goal.ts";
import { PersonalGoals, type PersonalGoal } from "./personal-goals.ts";
import { godModeNextAttemptDelay } from "./god-mode-goal.ts";
import { formatGodModeCountdown } from "../shared/god-mode-run.ts";

/** A restarted app gives its providers this long before a run's next attempt. */
const GOD_MODE_RESUME_DELAY_MS = 5_000;

export interface PersonalGoalHost {
  busy(botId:string, threadId:string): boolean;
  run(goal:PersonalGoal): Promise<{ok:boolean; text:string; tokens?:number; tools:number}>;
  interrupt(botId:string, threadId:string, goalId:string): Promise<void>;
  changed(goal:PersonalGoal): void;
  /** Whether GOD MODE covers this bot, so it may start a GOD MODE run. */
  godMode?(botId:string): boolean;
}
/** Serial continuation per goal; every provider turn still passes normal admission. */
export class PersonalGoalRuntime {
  readonly goals: PersonalGoals;
  private running = new Set<string>();
  private scheduled = new Map<string,ReturnType<typeof setImmediate>>();
  private host:PersonalGoalHost;
  constructor(path:string, host:PersonalGoalHost) {
    this.host = host;
    this.goals = new PersonalGoals(path, (goal) => host.changed(goal));
    // A GOD MODE run is non stop: one that was working when Atomic stopped
    // carries on with its remaining time.
    for (const goal of this.goals.liveGodModeRuns()) {
      this.running.add(goal.id);
      setTimeout(() => void this.run(goal), GOD_MODE_RESUME_DELAY_MS).unref?.();
    }
  }
  async command(botId:string, threadId:string, command:GoalCommand, trigger?:UsageTrigger): Promise<string> {
    if (command.action === "help") return GOAL_HELP;
    if (this.goals.loadError) return this.goals.loadError;
    let goal = this.goals.get(threadId);
    if (command.action === "status") return goal ? this.describe(goal) : "This conversation has no goal. " + GOAL_HELP;
    if (command.action === "start" || command.action === "replace" || command.action === "resume") {
      if (this.host.busy(botId,threadId) || (goal && this.running.has(goal.id))) throw new Error("This conversation is still working. Wait for its turn to settle.");
      if (command.action === "start" && command.godModeMs && !this.host.godMode?.(botId)) {
        throw new Error("A GOD MODE run needs GOD MODE on for this bot. Turn it on in Settings, then start the run again.");
      }
      // Show the current goal and the explicit choice instead of a bare refusal.
      if (command.action === "start" && goal && goal.status !== "completed" && goal.status !== "stopped") {
        return `This conversation already has a goal (${goal.status}): "${goal.objective}"\n${goal.detail}\nKeep it: /goal status, /goal resume or /goal pause.\nCancel it and start your new goal ("${command.objective}"): /goal replace ${command.objective}`;
      }
      const replaced = command.action === "replace" && goal && goal.status !== "completed" && goal.status !== "stopped" ? goal : undefined;
      if (command.action === "resume") goal = this.goals.resume(threadId,command);
      else if (command.action === "start" || command.action === "replace") {
        const input = { objective: command.objective, criteria: command.criteria, maxTurns: command.maxTurns, tokenBudget: command.tokenBudget, godModeMs: command.godModeMs, ...(trigger?.kind === "user" || trigger?.kind === "owner" ? {trigger} : {}) };
        goal = command.action === "replace" ? this.goals.replace(botId,threadId,input) : this.goals.start(botId,threadId,input);
      } else throw new Error("Unsupported goal command.");
      // Persist the human command before provider setup reads the conversation.
      this.running.add(goal.id);
      this.scheduled.set(goal.id,setImmediate(() => { this.scheduled.delete(goal!.id); void this.run(goal!); }));
      if (replaced) return `Cancelled the previous goal: "${replaced.objective}"\n` + this.describe(goal);
    } else {
      goal = this.goals.control(threadId,command.action);
      const pending = this.scheduled.get(goal.id);
      if (pending) { clearImmediate(pending); this.scheduled.delete(goal.id); this.running.delete(goal.id); }
      if (this.running.has(goal.id)) await this.host.interrupt(botId,threadId,goal.id);
    }
    return this.describe(goal);
  }
  private describe(goal:PersonalGoal) {
    if (goal.godMode) return `GOD MODE run ${goal.status}: ${goal.objective}\n${goal.detail}\nTime left: ${formatGodModeCountdown(goal.godMode.endsAt - Date.now())}. Attempts: ${goal.godMode.attempts + 1}.`;
    return `${goal.status}: ${goal.objective}\n${goal.detail}\nTurns: ${goal.turnCount}/${goal.maxTurns}. Tokens: ${goal.tokensUsed}${goal.tokenBudget === undefined ? "" : `/${goal.tokenBudget}`}.`;
  }
  steer(threadId:string) {
    const goal = this.goals.get(threadId);
    if (goal?.status === "working") {
      goal.status = "paused"; goal.detail = "You sent a message. Use /goal resume when ready to continue.";
      this.goals.touch(goal);
    }
  }
  private async run(goal:PersonalGoal) {
    this.running.add(goal.id);
    try {
      while (this.goals.begin(goal.id)) {
        if (goal.godMode && this.host.godMode && !this.host.godMode(goal.botId)) {
          goal.status = "stopped"; goal.detail = "GOD MODE was turned off, so the run stopped.";
          this.goals.touch(goal); break;
        }
        // A GOD MODE run treats a turn that could not start as a failed
        // attempt (settle keeps it working); an ordinary goal pauses below.
        const result = goal.godMode
          ? await this.host.run(goal).catch((error: unknown) => ({ok:false, text:error instanceof Error ? error.message : String(error), tools:0}))
          : await this.host.run(goal);
        this.goals.settle(goal.id,result);
        // Give queued human input priority before reserving another turn; a
        // GOD MODE run also pauses briefly after failed attempts.
        await new Promise<void>((resolve) => setTimeout(resolve,godModeNextAttemptDelay(goal)));
      }
    } catch {
      if (goal.status === "working") {
        goal.status = "paused"; goal.detail = "The next turn could not start. Check the conversation and use /goal resume.";
        this.goals.touch(goal);
      }
    } finally { this.running.delete(goal.id); }
  }
}

export async function receiveGoalCommand(runtime:PersonalGoalRuntime, store:Store, botId:string, threadId:string,
  command:GoalCommand, text:string, sendId:string | undefined, sender:Message["sender"], trigger?:UsageTrigger) {
  let result:string;
  try { result = await runtime.command(botId,threadId,command,trigger); }
  catch (error) { throw Object.assign(error instanceof Error ? error : new Error(String(error)), {status:409}); }
  return {...recordAnswer(store,threadId,text,result,sendId,sender),goalSummary:result};
}

/** What the person said and what Atomic answered by itself, without a turn. */
export function recordAnswer(store:Store, threadId:string, text:string, answer:string, sendId:string | undefined, sender:Message["sender"]) {
  const message = store.appendMessage(threadId,{role:"user",kind:"text",text,sendId,sender});
  store.appendMessage(threadId,{role:"bot",kind:"text",text:answer});
  return {ok:true as const,threadId,message};
}
