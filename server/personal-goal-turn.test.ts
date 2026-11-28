import { expect, it } from "vitest";
import type { Store } from "./store.ts";
import type { PersonalGoal } from "./personal-goals.ts";
import { addGoalGuard, removeGoalGuard, runPersonalGoalTurn, type GoalTurnGuard } from "./personal-goal-turn.ts";
it("does not leave an unbound output guard after turn admission fails",async()=>{
  const guards = new Map<string,Set<GoalTurnGuard>>();
  const goal = {id:"goal",botId:"bot",threadId:"thread",turnCount:1,objective:"Work"} as PersonalGoal;
  const store = {taskByThread:()=>undefined} as unknown as Store;
  await expect(runPersonalGoalTurn(goal,{
    store, addGuard:(thread,guard)=>addGoalGuard(guards,thread,guard),
    removeGuard:(thread,guard)=>removeGoalGuard(guards,thread,guard),
    subscribe:()=>()=>{}, ignore:()=>false, busy:()=>false,
    start:async()=>{throw new Error("No available engine");},
  })).rejects.toThrow("No available engine");
  expect(guards.size).toBe(0);
});
