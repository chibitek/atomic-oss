// A GOD MODE run on the goal runner: bounded by time, and every outcome that
// stops an ordinary goal (a failed turn, a question, a blocker, no progress,
// a turn that could not start, a restart) becomes the next attempt.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { parseGoalCommand } from "../shared/personal-goal.ts";
import { PersonalGoalRuntime, type PersonalGoalHost } from "./personal-goal-runtime.ts";
import { personalGoalInstructions, PersonalGoals } from "./personal-goals.ts";

const dirs: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function file() {
  const dir = mkdtempSync(join(tmpdir(), "atomic-god-mode-goal-")); dirs.push(dir);
  return join(dir, "goals.json");
}
const HOUR = 60 * 60_000;
const start = (goals: PersonalGoals, godModeMs = 2 * HOUR) =>
  goals.start("bot", "thread", { objective: "Ship the fix", criteria: [], maxTurns: 1000, godModeMs });
const envelope = (status: string, detail = "progress") =>
  `Work\n<openmaus-goal>${JSON.stringify(status === "continue" ? { status, next: "self", instruction: "next", detail } : { status, detail })}</openmaus-goal>`;

describe("/godmode command", () => {
  it("starts a two-hour run by default", () => {
    expect(parseGoalCommand("/godmode Ship the fix")).toEqual({ action: "start", objective: "Ship the fix", maxTurns: 1000, criteria: [], godModeMs: 2 * HOUR });
    expect(parseGoalCommand('/god-mode --hours 4 --done "tests pass" Ship')).toMatchObject({ godModeMs: 4 * HOUR, criteria: ["tests pass"], objective: "Ship" });
    expect(parseGoalCommand("/godmode --minutes 30 Ship")).toMatchObject({ godModeMs: 30 * 60_000 });
    expect(parseGoalCommand("/godmode stop")).toEqual({ action: "stop" });
    expect(() => parseGoalCommand("/godmode --hours 12 Ship")).toThrow(/8 hours/);
    expect(parseGoalCommand("/godmodes x")).toBeNull();
  });
});

describe("GOD MODE goal", () => {
  it("records the run with paid keys approved from the start", () => {
    const goal = start(new PersonalGoals(file()));
    expect(goal.godMode?.endsAt).toBe(goal.godMode!.startedAt + 2 * HOUR);
    expect(goal.godMode?.log[0]).toMatchObject({ stop: "paid-key", action: "approved" });
  });

  it("turns a failed turn into the next attempt instead of pausing", () => {
    const goals = new PersonalGoals(file());
    const goal = start(goals);
    goals.begin(goal.id);
    goals.settle(goal.id, { ok: false, text: "engine exhausted", tools: 0 });
    expect(goal.status).toBe("working");
    expect(goal.godMode).toMatchObject({ attempts: 1, failures: 1 });
    expect(goal.godMode?.log.at(-1)).toMatchObject({ stop: "turn-failed", action: "continued" });
  });

  it("answers the bot's question for the absent person", () => {
    const goals = new PersonalGoals(file());
    const goal = start(goals);
    goals.begin(goal.id);
    goals.settle(goal.id, { ok: true, text: envelope("needs-input", "Which database?"), tools: 1 });
    expect(goal.status).toBe("working");
    expect(goal.detail).toContain("will not answer");
    expect(goal.godMode?.log.at(-1)).toMatchObject({ stop: "question", action: "answered" });
  });

  it("never ends blocked, however often the same blocker comes back", () => {
    const goals = new PersonalGoals(file());
    const goal = start(goals);
    for (let i = 0; i < 4; i++) {
      goals.begin(goal.id);
      goals.settle(goal.id, { ok: true, text: envelope("blocked", "Codex subscription exhausted"), tools: 1 });
    }
    expect(goal.status).toBe("working");
    expect(goal.detail).toContain("another way");
  });

  it("nudges instead of pausing after three turns without progress", () => {
    const goals = new PersonalGoals(file());
    const goal = start(goals);
    for (let i = 0; i < 3; i++) {
      goals.begin(goal.id);
      goals.settle(goal.id, { ok: true, text: "thinking", tools: 0 });
    }
    expect(goal.status).toBe("working");
    expect(goal.detail).toContain("Change approach");
  });

  it("completes when the goal is done", () => {
    const goals = new PersonalGoals(file());
    const goal = start(goals);
    goals.begin(goal.id);
    goals.settle(goal.id, { ok: true, text: envelope("completed", "shipped"), tools: 2 });
    expect(goal.status).toBe("completed");
  });

  it("ends when the time is up, not at a turn count", () => {
    vi.useFakeTimers({ now: 0 });
    const goals = new PersonalGoals(file());
    const goal = start(goals, 10 * 60_000);
    expect(goals.begin(goal.id)).toBe(true);
    goals.settle(goal.id, { ok: true, text: envelope("continue"), tools: 1 });
    vi.setSystemTime(10 * 60_000);
    expect(goals.begin(goal.id)).toBe(false);
    expect(goal.status).toBe("limit-reached");
    expect(goal.detail).toContain("time is up");
  });

  it("keeps working across a restart while time is left", () => {
    const path = file();
    start(new PersonalGoals(path));
    expect(new PersonalGoals(path).get("thread")?.status).toBe("working");
    const plain = file();
    new PersonalGoals(plain).start("bot", "thread", { objective: "x", criteria: [], maxTurns: 20 });
    expect(new PersonalGoals(plain).get("thread")?.status).toBe("paused");
  });

  it("tells the bot not to ask", () => {
    const goal = start(new PersonalGoals(file()));
    const text = personalGoalInstructions(goal);
    expect(text).toContain("GOD MODE run");
    expect(text).not.toContain("Ask for required human input");
  });
});

function host(overrides: Partial<PersonalGoalHost> = {}): PersonalGoalHost & { runs: number } {
  const state = { runs: 0 };
  return Object.assign(state, {
    busy: () => false,
    run: async () => { state.runs += 1; return { ok: true, text: envelope("completed", "done"), tools: 1 }; },
    interrupt: async () => {},
    changed: () => {},
    godMode: () => true,
    ...overrides,
  });
}

describe("GOD MODE runtime", () => {
  it("refuses to start a run unless GOD MODE covers the bot", async () => {
    const runtime = new PersonalGoalRuntime(file(), host({ godMode: () => false }));
    await expect(runtime.command("bot", "thread", parseGoalCommand("/godmode Ship")!)).rejects.toThrow(/GOD MODE on/);
  });

  it("treats a turn that could not start as a failed attempt and tries again", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const h = host({
      run: async () => {
        calls += 1;
        if (calls === 1) throw new Error("dispatch failed");
        return { ok: true, text: envelope("completed", "done"), tools: 1 };
      },
    });
    const runtime = new PersonalGoalRuntime(file(), h);
    await runtime.command("bot", "thread", parseGoalCommand("/godmode Ship")!);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(2);
    expect(runtime.goals.get("thread")?.status).toBe("completed");
  });

  it("stops the run when GOD MODE is turned off", async () => {
    vi.useFakeTimers();
    let on = true;
    const h = host({ godMode: () => on, run: async () => { on = false; return { ok: true, text: envelope("continue"), tools: 1 }; } });
    const runtime = new PersonalGoalRuntime(file(), h);
    await runtime.command("bot", "thread", parseGoalCommand("/godmode Ship")!);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(runtime.goals.get("thread")).toMatchObject({ status: "stopped", detail: expect.stringContaining("turned off") });
  });

  it("stops on /godmode stop", async () => {
    vi.useFakeTimers();
    const runtime = new PersonalGoalRuntime(file(), host({ run: () => new Promise(() => {}) }));
    await runtime.command("bot", "thread", parseGoalCommand("/godmode Ship")!);
    await vi.advanceTimersByTimeAsync(10);
    await runtime.command("bot", "thread", parseGoalCommand("/godmode stop")!);
    expect(runtime.goals.get("thread")?.status).toBe("stopped");
  });
});
