import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseGoalCommand } from "../shared/personal-goal.ts";
import { PersonalGoals } from "./personal-goals.ts";
const dirs: string[] = [];
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "atomic-goals-")); dirs.push(dir);
  return { dir, goals: new PersonalGoals(join(dir, "goals.json")) };
}
it("parses controls and bounded budgets without mistaking ordinary text for commands", () => {
  expect(parseGoalCommand("/goalie hello")).toBeNull();
  expect(parseGoalCommand('/goal --tokens 100 --done "tests pass" Fix it')).toMatchObject({action:"start",tokenBudget:100,criteria:["tests pass"],objective:"Fix it"});
  expect(() => parseGoalCommand("/goal --turns -1 Fix it")).toThrow();
  expect(() => parseGoalCommand("/goal stop now")).toThrow();
});
it("persists a goal, pauses after restart and prevents overlapping objectives", () => {
  const {dir,goals} = fixture();
  goals.start("bot", "thread", {objective:"Fix the parser",criteria:[],maxTurns:20});
  expect(() => goals.start("bot","thread",{objective:"Other",criteria:[],maxTurns:20})).toThrow();
  const restored = new PersonalGoals(join(dir,"goals.json"));
  expect(restored.get("thread")?.status).toBe("paused");
  expect(restored.get("other")).toBeUndefined();
});
it("enforces token budgets and requires evidence for completion criteria", () => {
  const {goals} = fixture();
  const goal = goals.start("bot","thread",{objective:"Fix it",criteria:["tests pass"],maxTurns:20,tokenBudget:100});
  goals.begin(goal.id);
  goals.settle(goal.id,{ok:true,text:'Done\n<openmaus-goal>{"status":"completed","detail":"Done"}</openmaus-goal>',tokens:50,tools:1});
  expect(goal.status).toBe("working");
  goals.begin(goal.id);
  goals.settle(goal.id,{ok:true,text:'Working\n<openmaus-goal>{"status":"continue","next":"self","instruction":"test"}</openmaus-goal>',tokens:50,tools:1});
  expect(goal.status).toBe("limit-reached");
  expect(() => goals.resume("thread")).toThrow();
  goals.resume("thread",{tokenBudget:200});
  expect(goal.tokensUsed).toBe(100);
});
it("does not let a late completion undo pause or stop", () => {
  const {goals} = fixture();
  const goal = goals.start("bot","thread",{objective:"Fix it",criteria:[],maxTurns:20});
  goals.begin(goal.id); goals.control("thread","stop");
  goals.settle(goal.id,{ok:true,text:'<openmaus-goal>{"status":"completed","detail":"Verified"}</openmaus-goal>',tokens:12,tools:1});
  expect(goal.status).toBe("stopped"); expect(goal.tokensUsed).toBe(12);
});

it("preserves corrupt state and disables goals without stopping the application",()=>{
  const {dir} = fixture(); const file = join(dir,"goals.json"); writeFileSync(file,"broken JSON");
  const goals = new PersonalGoals(file);
  expect(goals.loadError).toContain("preserved");
  expect(()=>goals.start("bot","thread",{objective:"Work",criteria:[],maxTurns:20})).toThrow();
  expect(readFileSync(file,"utf8")).toBe("broken JSON");
});
it("pauses token-limited goals when the engine reports no usage",()=>{
  const {goals} = fixture(); const goal = goals.start("bot","thread",{objective:"Work",criteria:[],maxTurns:20,tokenBudget:100});
  goals.begin(goal.id); goals.settle(goal.id,{ok:true,text:'<openmaus-goal>{"status":"completed","detail":"Done"}</openmaus-goal>',tools:1});
  expect(goal.status).toBe("paused"); expect(goal.detail).toContain("did not report");
});
it("accepts blocked only after three consecutive matching blockers",()=>{
  const {goals} = fixture(); const goal = goals.start("bot","thread",{objective:"Work",criteria:[],maxTurns:20});
  for(let i=0;i<3;i++) {
    goals.begin(goal.id); goals.settle(goal.id,{ok:true,text:`Attempt ${i}<openmaus-goal>{"status":"blocked","detail":"Dependency unavailable"}</openmaus-goal>`,tokens:1,tools:1});
    expect(goal.status).toBe(i===2 ? "blocked" : "working");
  }
});
