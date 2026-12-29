import { GOAL_APPROVAL_POLICY } from "../shared/goal-approval-policy.ts";
import type { ReplayEntry } from "./context-rebuild.ts";
import { taskScopeInstructions } from "./task-scope.ts";
import { redactSecretsInText } from "./redact.ts";
import { existsSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { writeFileAtomic } from "./atomic.ts";
import { parseGroupGoalDecision } from "./group-goal-run.ts";
import type { GoalCommand } from "../shared/personal-goal.ts";
import { GOD_MODE_ACTIONS, GOD_MODE_STOP_KINDS, godModeRunInstructions } from "../shared/god-mode-run.ts";
import { beginGodModeTurn, godModeRunLive, newGodModeRun, settleGodModeTurn } from "./god-mode-goal.ts";

const godModeLog = z.object({ at: z.number(), stop: z.enum(GOD_MODE_STOP_KINDS), action: z.enum(GOD_MODE_ACTIONS), detail: z.string() });

const goalSchema = z.object({
  id: z.string(), botId: z.string(), threadId: z.string(), objective: z.string(),
  criteria: z.array(z.string()), maxTurns: z.number().int().positive().max(1000),
  tokenBudget: z.number().int().positive().optional(), tokensUsed: z.number().nonnegative(),
  turnCount: z.number().int().nonnegative(),
  status: z.enum(["working", "paused", "completed", "needs-input", "blocked", "limit-reached", "stopped", "failed"]),
  detail: z.string(), createdAt: z.number(), updatedAt: z.number(),
  trigger: z.union([z.object({kind:z.literal("owner")}),z.object({kind:z.literal("user"),email:z.string().optional(),label:z.string().optional()})]).optional(),
  receiptMessageId: z.string().optional(), missing: z.number(), noProgress: z.number(),
  repeated: z.number(), lastReply: z.string(), lastBlocker: z.string(), blockers: z.number(),
  /** A GOD MODE run (server/god-mode-goal.ts): bounded by time, not turns. */
  godMode: z.object({ startedAt: z.number(), endsAt: z.number(), attempts: z.number(), failures: z.number(),
    log: z.array(godModeLog) }).optional(),
});
export type PersonalGoal = z.infer<typeof goalSchema>;
type Start = Pick<Extract<GoalCommand, {action:"start" | "replace"}>, "objective" | "criteria" | "maxTurns" | "tokenBudget" | "godModeMs"> & {trigger?:PersonalGoal["trigger"]};
const terminal = (goal: PersonalGoal) => goal.status === "completed" || goal.status === "stopped";

/** A single durable objective per conversation. No provider, timer or authority lives here. */
export class PersonalGoals {
  private records: PersonalGoal[];
  readonly loadError?: string;
  private path: string;
  private changed: (goal: PersonalGoal) => void;
  constructor(path: string, changed: (goal: PersonalGoal) => void = () => {}) {
    this.path = path; this.changed = changed;
    this.records = [];
    try { this.records = existsSync(path) ? z.array(goalSchema).parse(JSON.parse(readFileSync(path,"utf8"))) : []; }
    catch { this.loadError = "Saved goal state could not be read. It has been preserved for recovery; goals are paused."; }
    for (const goal of this.records) if (goal.status === "working" && !godModeRunLive(goal, Date.now())) {
      goal.status = "paused"; goal.detail = "Atomic restarted. Use /goal resume to continue.";
      goal.updatedAt = Date.now();
    }
    if (this.records.length) { this.save(); this.records.forEach(this.changed); }
  }
  private save() { writeFileAtomic(this.path, JSON.stringify(this.records), {mode:0o600}); }
  touch(goal: PersonalGoal) { goal.updatedAt = Date.now(); goal.detail = redactSecretsInText(goal.detail); this.changed(goal); this.save(); }
  get(threadId: string) { return this.records.findLast((goal) => goal.threadId === threadId); }
  /** GOD MODE runs still inside their time, e.g. after a restart. */
  liveGodModeRuns() { return this.records.filter((goal) => godModeRunLive(goal, Date.now())); }
  byId(id: string) { return this.records.find((goal) => goal.id === id); }
  start(botId: string, threadId: string, input: Start) {
    if (this.loadError) throw new Error(this.loadError);
    const previous = this.get(threadId);
    if (previous && !terminal(previous)) throw new Error(`This conversation already has a goal (${previous.status}): "${previous.objective}". Keep it, or cancel it and start a new one with /goal replace <objective>.`);
    const { godModeMs, ...plain } = input;
    const goal: PersonalGoal = goalSchema.parse({ ...plain, ...(godModeMs ? { godMode: newGodModeRun(Date.now(), godModeMs) } : {}), objective:redactSecretsInText(input.objective), criteria:input.criteria.map(redactSecretsInText), id:randomUUID(), botId, threadId,
      tokensUsed:0, turnCount:0, status:"working", detail:"Starting goal.",
      createdAt:Date.now(), updatedAt:Date.now(), missing:0, noProgress:0, repeated:0, lastReply:"", lastBlocker:"", blockers:0 });
    this.records.push(goal); this.touch(goal); return goal;
  }
  /** Cancel the current unfinished goal, then start the new one. */
  replace(botId: string, threadId: string, input: Start) {
    const previous = this.get(threadId);
    if (previous && !terminal(previous)) {
      previous.status = "stopped"; previous.detail = "Cancelled and replaced by a new goal.";
      this.touch(previous);
    }
    return this.start(botId, threadId, input);
  }
  control(threadId: string, action: "pause" | "stop") {
    const goal = this.get(threadId);
    if (!goal) throw new Error("This conversation has no goal.");
    if (!terminal(goal)) {
      goal.status = action === "pause" ? "paused" : "stopped";
      goal.detail = action === "pause" ? "Paused by you." : "Stopped by you.";
      this.touch(goal);
    }
    return goal;
  }
  resume(threadId: string, budgets: {maxTurns?:number; tokenBudget?:number} = {}) {
    const goal = this.get(threadId);
    if (!goal || terminal(goal)) throw new Error("There is no unfinished goal to resume.");
    if (goal.status === "working") throw new Error("This goal is already working.");
    const maxTurns = budgets.maxTurns ?? goal.maxTurns;
    const tokenBudget = budgets.tokenBudget ?? goal.tokenBudget;
    if (goal.turnCount >= maxTurns || (tokenBudget !== undefined && goal.tokensUsed >= tokenBudget)) {
      throw new Error("The goal has reached its budget. Resume with a higher --turns or --tokens total.");
    }
    goal.maxTurns = maxTurns; goal.tokenBudget = tokenBudget;
    goal.status = "working"; goal.detail = "Resuming. Inspect current state before continuing.";
    goal.missing = goal.noProgress = goal.repeated = goal.blockers = 0;
    goal.lastReply = goal.lastBlocker = "";
    this.touch(goal); return goal;
  }
  begin(id: string) {
    const goal = this.byId(id);
    if (!goal || goal.status !== "working") return false;
    if (goal.godMode && !beginGodModeTurn(goal as PersonalGoal & {godMode:NonNullable<PersonalGoal["godMode"]>}, Date.now())) { this.touch(goal); return false; }
    if (goal.turnCount >= goal.maxTurns || (goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget)) {
      goal.status = "limit-reached"; goal.detail = "Goal budget reached."; this.touch(goal); return false;
    }
    goal.turnCount++; this.touch(goal); return true;
  }
  settle(id: string, result: {ok:boolean; text:string; tokens?:number; tools:number}) {
    const goal = this.byId(id);
    if (!goal) return;
    if (result.tokens !== undefined && Number.isFinite(result.tokens)) goal.tokensUsed += Math.max(0,result.tokens);
    if (goal.status !== "working") { this.touch(goal); return; }
    const parsed = parseGroupGoalDecision(result.text);
    const decision = parsed.decision;
    const reply = createHash("sha256").update(parsed.visibleText.trim()).digest("hex");
    if (decision?.status !== "blocked") { goal.blockers = 0; goal.lastBlocker = ""; }
    goal.repeated = reply && reply === goal.lastReply ? goal.repeated + 1 : 1;
    goal.lastReply = reply;
    goal.noProgress = result.tools ? 0 : goal.noProgress + 1;
    goal.missing = decision ? 0 : goal.missing + 1;
    if (!result.ok) { goal.status = "paused"; goal.detail = "The turn did not finish successfully. Resume when ready."; }
    else if (goal.tokenBudget !== undefined && result.tokens === undefined) {
      goal.status = "paused"; goal.detail = "The engine did not report token usage. The token budget cannot be verified.";
    } else if (decision?.status === "completed") {
      // Evidence is reported by the worker, never presented as an independent verification.
      const close = result.text.lastIndexOf("</openmaus-goal>");
      const open = result.text.lastIndexOf("<openmaus-goal>", close);
      const payload = open < 0 ? "{}" : result.text.slice(open + "<openmaus-goal>".length, close);
      let evidence: unknown;
      try { evidence = JSON.parse(payload ?? "{}").evidence; } catch { /* malformed evidence cannot complete */ }
      if (goal.criteria.length && (!Array.isArray(evidence) || evidence.length !== goal.criteria.length || evidence.some((item) => typeof item !== "string" || !item.trim()))) {
        goal.detail = "Completion needs evidence for every criterion. Verify the remaining criteria.";
      } else { goal.status = "completed"; goal.detail = decision.detail; }
    } else if (decision?.status === "needs-input") { goal.status = "needs-input"; goal.detail = decision.detail; }
    else if (decision?.status === "blocked") {
      const blocker = createHash("sha256").update(decision.detail.trim().toLowerCase()).digest("hex");
      goal.blockers = blocker === goal.lastBlocker ? goal.blockers + 1 : 1;
      goal.lastBlocker = blocker;
      goal.detail = goal.blockers >= 3 ? decision.detail : `Try an alternative and verify the blocker: ${decision.detail}`;
      if (goal.blockers >= 3) goal.status = "blocked";
    } else { goal.detail = decision?.detail ?? "Continue the objective and report a valid goal status."; }
    // A GOD MODE run never stops on a failure, a question or a blocker.
    if (goal.godMode && goal.status !== "completed") settleGodModeTurn(goal as PersonalGoal & {godMode:NonNullable<PersonalGoal["godMode"]>}, Date.now(), result, decision);
    if (goal.status === "working") {
      if (goal.turnCount >= goal.maxTurns || (goal.tokenBudget !== undefined && goal.tokensUsed >= goal.tokenBudget)) {
        goal.status = "limit-reached"; goal.detail = "Goal budget reached. Resume with a higher total to continue.";
      } else if (goal.missing >= 3 || goal.noProgress >= 3 || goal.repeated >= 3) {
        goal.status = "paused"; goal.detail = "No measurable progress across three turns. Resume with more direction.";
      }
    }
    this.touch(goal);
  }
}

export function personalGoalInstructions(goal: PersonalGoal, conversation: readonly ReplayEntry[] = []): string {
  if (goal.godMode) return godModeRunInstructions({ ...goal, godMode: goal.godMode }, Date.now());
  return [
    "You are pursuing this conversation's durable goal. Complete authorized work; ordinary turn completion does not end the goal.",
    `Objective: ${goal.objective}`,
    `Completion criteria: ${JSON.stringify(goal.criteria)}. Supply one non-empty evidence string per criterion when completed.`,
    `Turn ${goal.turnCount}/${goal.maxTurns}. Tokens used: ${goal.tokensUsed}; budget: ${goal.tokenBudget ?? "not set"}.`,
    `Progress: ${goal.detail}`,
    taskScopeInstructions(conversation),
    GOAL_APPROVAL_POLICY,
    "Use needs-input for the exact missing information, uncovered consequential action, or unsatisfied platform gate. Never claim completion from intent alone.",
    'End with a private envelope: <openmaus-goal>{"status":"continue","next":"self","instruction":"next concrete step","detail":"progress"}</openmaus-goal>',
    'Or status completed, needs-input or blocked with detail and no next/instruction. For completed include "evidence":["verification for criterion 1", ...].',
    "Write useful visible results before the envelope. Never show or explain the envelope. On resume inspect current state before acting.",
  ].join("\n");
}
