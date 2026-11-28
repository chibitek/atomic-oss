// A routine's receipt must not say "completed" when the tools the run needed
// failed under it (docs/verification/mcp-discovery-recovery.md, the
// 2026-10-29 incident: an ok model turn, no sweep performed).
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { RoutineManager, type RoutineRun } from "./routines.ts";
import { RoutineToolProblems } from "./routine-tool-problems.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const START = Date.parse("2026-09-13T08:00:00Z");

async function runningRoutine(options: { pending?: () => boolean; beforeSettle?: (threadId: string) => void } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "routine-tools-"));
  dirs.push(dir);
  let now = START;
  let task = 0;
  const failed: RoutineRun[] = [];
  const manager = new RoutineManager({
    file: join(dir, "routines.json"),
    now: () => now,
    emit: () => {},
    botState: () => "ready",
    goalState: () => "ready",
    createTask: () => ({ threadId: `thread-${++task}` }),
    createGoalTask: () => ({ threadId: "goal-thread" }),
    startTurn: async () => {},
    startGoal: async () => {},
    interruptTurn: async () => {},
    interruptGoal: async () => {},
    onRunFailed: (run) => failed.push(run),
    hasPendingDelegations: () => options.pending?.() === true,
    beforeSettle: options.beforeSettle,
  });
  const routine = manager.create({
    name: "Morning sweep", prompt: "Sweep the board", botId: "bot-1",
    schedule: { type: "interval", everyMinutes: 60, anchorAt: START },
  });
  now = routine.nextRunAt!;
  await manager.tick();
  const finish = () => manager.handleRuntimeEvent({
    eventId: "done", provider: "fake", threadId: "thread-1", createdAt: new Date().toISOString(), type: "turn.completed", ok: true,
  });
  return { manager, failed, finish };
}

describe("a routine whose tools failed", () => {
  it("is filed as failed, with the reason, when the model turn itself ended ok", async () => {
    const h = await runningRoutine();
    expect(h.manager.listRuns()[0].status).toBe("running");
    h.manager.noteToolProblem("thread-1", 'the "mochii" MCP server would not start; the turn ran on without its tools');
    h.finish();
    const [run] = h.manager.listRuns();
    expect(run.status).toBe("failed");
    expect(run.error).toContain("Tools failed during this run");
    expect(run.error).toContain('"mochii" MCP server would not start');
    expect(h.failed.map((failure) => failure.id)).toEqual([run.id]);
  });

  it("is still filed as completed when no tool failed", async () => {
    const h = await runningRoutine();
    h.finish();
    expect(h.manager.listRuns()[0]).toMatchObject({ status: "completed" });
    expect(h.manager.listRuns()[0].error).toBeUndefined();
    expect(h.failed).toEqual([]);
  });

  it("counts a failure the gates reported only as the turn ended", async () => {
    let manager: RoutineManager | undefined;
    const h = await runningRoutine({ beforeSettle: (threadId) => manager?.noteToolProblem(threadId, "the \"nexus\" MCP server stopped during the turn") });
    manager = h.manager;
    h.finish();
    expect(h.manager.listRuns()[0].status).toBe("failed");
  });

  it("keeps the failure while delegated work is pending and files it when the run settles", async () => {
    let pending = true;
    const h = await runningRoutine({ pending: () => pending });
    h.manager.noteToolProblem("thread-1", "the \"mochii\" MCP server would not start");
    h.finish();
    expect(h.manager.listRuns()[0].status).toBe("waiting");
    pending = false;
    h.finish();
    expect(h.manager.listRuns()[0].status).toBe("failed");
  });

  it("does not charge one thread's failure to another thread's run", async () => {
    const h = await runningRoutine();
    h.manager.noteToolProblem("some-other-thread", "the \"mochii\" MCP server would not start");
    h.finish();
    expect(h.manager.listRuns()[0].status).toBe("completed");
  });
});

describe("the record of tool failures for a run", () => {
  it("is consumed when the run settles, repeats once, and never carries a secret", () => {
    const problems = new RoutineToolProblems();
    problems.note("run-1", "server down");
    problems.note("run-1", "server down");
    problems.note("run-1", "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 refused");
    const text = problems.settle("run-1");
    expect(text).toContain("server down; ");
    expect(text?.match(/server down/g)).toHaveLength(1);
    expect(text).not.toContain("abcdefghijklmnopqrstuvwxyz0123456789");
    expect(problems.settle("run-1")).toBeNull();
  });
});
