import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { parseGoalCommand } from "../shared/personal-goal.ts";
import { PersonalGoals, personalGoalInstructions } from "./personal-goals.ts";
import { PersonalGoalRuntime } from "./personal-goal-runtime.ts";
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
  expect(() => goals.start("bot","thread",{objective:"Other",criteria:[],maxTurns:20})).toThrow(/already has a goal.*Fix the parser.*\/goal replace/);
  const restored = new PersonalGoals(join(dir,"goals.json"));
  expect(restored.get("thread")?.status).toBe("paused");
  expect(restored.get("other")).toBeUndefined();
});
it("states the current goal and offers keep or replace when a new goal is tried", async () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-goals-")); dirs.push(dir);
  const runtime = new PersonalGoalRuntime(join(dir,"goals.json"), {
    busy: () => false, changed: () => {}, interrupt: async () => {},
    run: async () => ({ok:true, text:'Done<openmaus-goal>{"status":"completed","detail":"Done"}</openmaus-goal>', tools:1}),
  });
  runtime.goals.start("bot","thread",{objective:"First goal",criteria:[],maxTurns:20});
  const choice = await runtime.command("bot","thread",{action:"start",objective:"Second goal",criteria:[],maxTurns:20});
  expect(choice).toContain('already has a goal'); expect(choice).toContain("First goal");
  expect(choice).toContain("/goal replace Second goal"); expect(choice).toContain("Keep it");
  expect(runtime.goals.get("thread")?.objective).toBe("First goal");
  const replaced = await runtime.command("bot","thread",{action:"replace",objective:"Second goal",criteria:[],maxTurns:20});
  expect(replaced).toContain('Cancelled the previous goal: "First goal"'); expect(replaced).toContain("Second goal");
  await expect.poll(() => runtime.goals.get("thread")?.status).toBe("completed");
});
it("parses replace and replaces the current goal only on that explicit command", () => {
  expect(parseGoalCommand('/goal replace --turns 5 --done "tests pass" New thing')).toMatchObject({action:"replace",maxTurns:5,criteria:["tests pass"],objective:"New thing"});
  expect(parseGoalCommand("/goal replace")).toMatchObject({action:"help"});
  const {goals} = fixture();
  const old = goals.start("bot","thread",{objective:"Old goal",criteria:[],maxTurns:20});
  const fresh = goals.replace("bot","thread",{objective:"New goal",criteria:[],maxTurns:20});
  expect(old.status).toBe("stopped"); expect(old.detail).toContain("replaced");
  expect(fresh.status).toBe("working"); expect(goals.get("thread")?.id).toBe(fresh.id);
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

it("carries ordinary approved goal scope after restart and resume without an opt-in", () => {
  const {dir, goals} = fixture();
  const objective = "Fix the parser and open a PR. Do not merge or deploy.";
  goals.start("bot", "thread", {objective, criteria:[], maxTurns:20});
  const restored = new PersonalGoals(join(dir, "goals.json"));
  const resumed = restored.resume("thread");
  const instructions = personalGoalInstructions(resumed);
  expect(instructions).toContain(`Objective: ${objective}`);
  expect(instructions).toContain("No separate opt-in");
  expect(instructions).toContain("Goal mode alone is not blanket permission");
  expect(instructions).toContain("exclusions, narrowing, and revocations");
  expect(instructions).toContain("Tool access controls remain in force");
  expect(instructions).toContain("Always merge all PRs when ready");
  expect(instructions).toContain("within the user-authorized repository and task scope");
});

it("keeps approval and later revocation despite intervening assistant output", () => {
  const {goals} = fixture();
  const goal = goals.start("bot", "thread", {objective:"Fix it",criteria:[],maxTurns:20});
  const conversation = [
    {id:"approval", role:"user" as const, text:"Approve implementation and PR. Do not deploy."},
    ...Array.from({length:50}, (_, i) => ({id:String(i), role:"assistant" as const, text:"Tool results ".repeat(1000)})),
    {id:"restriction", role:"user" as const, text:"Withdraw PR approval. Keep changes local."},
  ];
  const instructions = personalGoalInstructions(goal, conversation);
  expect(instructions).toContain(conversation[0]!.text);
  expect(instructions).toContain(conversation.at(-1)!.text);
  expect(instructions).not.toContain("Tool results");
  expect(instructions.indexOf("approval")).toBeLessThan(instructions.indexOf("restriction"));
  const narrowed = personalGoalInstructions(goal, conversation.slice(-1));
  expect(narrowed).not.toContain("Approve implementation");
  expect(narrowed).toContain("Withdraw PR approval");
});

it("requires original history when user scope exceeds the bounded context", () => {
  const {goals} = fixture();
  const goal = goals.start("bot", "thread", {objective:"Fix it",criteria:[],maxTurns:20});
  const instructions = personalGoalInstructions(goal, [{id:"large", role:"user", text:"x".repeat(20_000)}]);
  expect(instructions).toContain("Retrieve the original conversation messages");
  const scope = JSON.parse(instructions.split("\n").find(line => line.startsWith('[{'))!);
  expect(scope).toHaveLength(1);
  expect(Buffer.byteLength(scope[0].text)).toBeLessThanOrEqual(12_000);
});

it("keeps approval text while removing image transport paths from scope history", () => {
  const {goals} = fixture();
  const goal = goals.start("bot", "thread", {objective:"Fix it",criteria:[],maxTurns:20});
  const instructions = personalGoalInstructions(goal, [{id:"approval", role:"user", text:'Publish this fix.\n<attached-image path="/private/image.png" name="image.png" />'}]);
  expect(instructions).toContain("Publish this fix.");
  expect(instructions).not.toContain("/private/image.png");
  expect(instructions).not.toContain("attached-image");
});
