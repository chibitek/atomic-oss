// Daily schedules fire at a wall-clock time in a time zone, whatever zone
// the host runs in, and the scheduler survives slow and hung starts.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { hostTimeZone } from "../shared/zoned-time.ts";
import { nextDailyOccurrence } from "./routine-daily-schedule.ts";
import { bounded, ROUTINE_START_TIMED_OUT } from "./routine-tick-guard.ts";
import { nextOccurrence, RoutineManager, type RoutineManagerOptions, type RoutineSchedule } from "./routines.ts";

const NEW_YORK = "America/New_York";
const EVERY_DAY = [0, 1, 2, 3, 4, 5, 6];
const daily = (time: string, weekdays = EVERY_DAY): RoutineSchedule => ({ type: "daily", time, weekdays });
const at = (iso: string) => Date.parse(iso);
const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function harness(start: number, overrides: Partial<RoutineManagerOptions> = {}) {
  let now = start;
  let task = 0;
  const dir = mkdtempSync(join(tmpdir(), "omb-routine-zones-"));
  dirs.push(dir);
  const started: string[] = [];
  const failed: Array<{ botId: string; error?: string }> = [];
  const manager = new RoutineManager({
    file: join(dir, "routines.json"),
    now: () => now,
    emit: () => {},
    botState: () => "ready",
    createTask: () => ({ threadId: `thread-${++task}` }),
    startTurn: async (botId) => { started.push(botId); },
    onRunFailed: (run) => failed.push({ botId: run.botId, error: run.error }),
    ...overrides,
  });
  return { manager, started, failed, setNow: (value: number) => { now = value; } };
}

describe("daily schedules in a time zone", () => {
  it("keeps 9:00 in New York at 9:00 across the March clock change", () => {
    const first = nextOccurrence(daily("09:00"), at("2026-03-07T14:00:00Z"), NEW_YORK);
    expect(iso(first)).toBe("2026-03-08T13:00:00.000Z");
    expect(iso(nextOccurrence(daily("09:00"), first!, NEW_YORK))).toBe("2026-03-09T13:00:00.000Z");
  });

  it("keeps 9:00 in New York at 9:00 across the November clock change", () => {
    const first = nextOccurrence(daily("09:00"), at("2026-10-31T13:00:00Z"), NEW_YORK);
    expect(iso(first)).toBe("2026-11-01T14:00:00.000Z");
    expect(iso(nextOccurrence(daily("09:00"), first!, NEW_YORK))).toBe("2026-11-02T14:00:00.000Z");
  });

  it("fires once for a time the clocks skip or repeat", () => {
    // 2:30 does not exist on March 8: an hour past the jump, then 2:30 again the next day.
    expect(iso(nextOccurrence(daily("02:30"), at("2026-03-08T05:00:00Z"), NEW_YORK))).toBe("2026-03-08T07:30:00.000Z");
    expect(iso(nextOccurrence(daily("02:30"), at("2026-03-08T07:30:00Z"), NEW_YORK))).toBe("2026-03-09T06:30:00.000Z");
    // 1:30 happens twice on November 1: the first one, then the next day.
    expect(iso(nextOccurrence(daily("01:30"), at("2026-11-01T04:00:00Z"), NEW_YORK))).toBe("2026-11-01T05:30:00.000Z");
    expect(iso(nextOccurrence(daily("01:30"), at("2026-11-01T05:30:00Z"), NEW_YORK))).toBe("2026-11-02T06:30:00.000Z");
  });

  it("reads the time and the weekday in the routine's zone, not the host's", () => {
    const after = at("2026-07-01T00:00:00Z");
    expect(iso(nextOccurrence(daily("09:00"), after, "UTC"))).toBe("2026-07-01T09:00:00.000Z");
    expect(iso(nextOccurrence(daily("09:00"), after, NEW_YORK))).toBe("2026-07-01T13:00:00.000Z");
    // Monday 02:00 UTC is still Sunday evening in New York.
    const sundays = daily("23:00", [0]);
    expect(iso(nextOccurrence(sundays, at("2026-07-06T02:00:00Z"), NEW_YORK))).toBe("2026-07-06T03:00:00.000Z");
    expect(iso(nextOccurrence(sundays, at("2026-07-06T02:00:00Z"), "UTC"))).toBe("2026-07-12T23:00:00.000Z");
    expect(iso(nextOccurrence(daily("09:00", [1]), at("2026-03-07T14:00:00Z"), NEW_YORK))).toBe("2026-03-09T13:00:00.000Z");
    expect(nextDailyOccurrence("09:00", [], after, NEW_YORK)).toBeNull();
  });

  it("falls back to this computer's zone, as before", () => {
    const after = at("2026-07-01T00:00:00Z");
    const local = new Date(after);
    local.setHours(9, 0, 0, 0);
    if (local.getTime() <= after) local.setDate(local.getDate() + 1);
    expect(nextOccurrence(daily("09:00"), after)).toBe(local.getTime());
    expect(nextOccurrence(daily("09:00"), after)).toBe(nextOccurrence(daily("09:00"), after, hostTimeZone()));
  });

  it("schedules a manager's daily routines in the workspace zone it was given", () => {
    const h = harness(at("2026-03-07T14:00:00Z"), { timeZone: NEW_YORK });
    const routine = h.manager.create({ name: "Brief", prompt: "Morning brief", botId: "maus-1", schedule: daily("09:00") });
    expect(iso(routine.nextRunAt ?? null)).toBe("2026-03-08T13:00:00.000Z");
  });
});

describe("a scheduler that slow and hung starts cannot freeze", () => {
  const start = at("2026-09-13T08:00:00Z");
  const routineFor = (botId: string) => ({ name: `Check ${botId}`, prompt: "Check the fixture", botId, schedule: { type: "interval" as const, everyMinutes: 5, anchorAt: start } });

  it("runs a tick that was asked for during a slow start once that start ends", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const started: string[] = [];
    const h = harness(start, { startTurn: async (botId) => { started.push(botId); if (botId === "slow") await gate; } });
    const slow = h.manager.create(routineFor("slow"));
    const other = h.manager.create(routineFor("other"));
    h.manager.runNow(slow.id);
    const first = h.manager.tick();
    await expect.poll(() => started).toEqual(["slow"]);
    expect(h.manager.isTicking).toBe(true);
    h.manager.runNow(other.id);
    await h.manager.tick();
    expect(started).toEqual(["slow"]);
    release();
    await first;
    await expect.poll(() => started).toEqual(["slow", "other"]);
    await expect.poll(() => h.manager.isTicking).toBe(false);
  });

  it("fails a run whose start never settles, and still fires the routines after it", async () => {
    const started: string[] = [];
    const h = harness(start, { startTimeoutMs: 40, startTurn: (botId) => { started.push(botId); return botId === "hung" ? new Promise<void>(() => {}) : Promise.resolve(); } });
    const hung = h.manager.create(routineFor("hung"));
    const fine = h.manager.create(routineFor("fine"));
    h.manager.runNow(hung.id);
    h.manager.runNow(fine.id);
    await h.manager.tick();
    await expect.poll(() => started).toEqual(["hung", "fine"]);
    expect(h.failed).toEqual([{ botId: "hung", error: ROUTINE_START_TIMED_OUT }]);
    expect(h.manager.isTicking).toBe(false);
    const runs = h.manager.listRuns();
    expect(runs.find((run) => run.botId === "hung")?.status).toBe("failed");
    expect(runs.find((run) => run.botId === "fine")?.status).toBe("running");
    // The next scheduled occurrence still fires.
    h.manager.handleRuntimeEvent({ eventId: "done", provider: "fake", threadId: runs.find((run) => run.botId === "fine")!.threadId!, createdAt: new Date().toISOString(), type: "turn.completed", ok: true });
    h.setNow(start + 5 * 60_000);
    await h.manager.tick();
    await expect.poll(() => started.filter((botId) => botId === "fine")).toHaveLength(2);
  });

  it("bounds a promise without swallowing its own result or failure", async () => {
    await expect(bounded(Promise.resolve(7), 1_000, "late")).resolves.toBe(7);
    await expect(bounded(Promise.reject(new Error("boom")), 1_000, "late")).rejects.toThrow("boom");
    await expect(bounded(new Promise<void>(() => {}), 20, "late")).rejects.toThrow("late");
    await expect(bounded(undefined, 20, "late")).resolves.toBeUndefined();
  });
});
