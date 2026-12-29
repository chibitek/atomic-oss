import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { isRoutineProblemRun } from "../shared/routines.ts";
import { RoutineManager, type RoutineManagerOptions, type RoutineRun } from "./routines.ts";

const dirs: string[] = [];
type Emitted = Parameters<NonNullable<RoutineManagerOptions["emit"]>>[0];

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "omb-routine-settle-"));
  dirs.push(dir);
  let now = new Date(2026, 7, 17, 8, 0, 0).getTime();
  let task = 0;
  const emitted: Emitted[] = [];
  const options: RoutineManagerOptions = {
    file: join(dir, "routines.json"),
    now: () => now,
    emit: (payload) => emitted.push(payload),
    botState: () => "ready",
    createTask: () => ({ threadId: `thread-${++task}` }),
    startTurn: async () => {},
  };
  return { manager: new RoutineManager(options), options, emitted, setNow: (value: number) => (now = value) };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it("keeps a routine whose schedule cannot load when unrelated work saves", () => {
  const h = harness();
  const schedule = { type: "interval" as const, everyMinutes: 5, anchorAt: new Date(2026, 7, 17, 8, 5).getTime() };
  const broken = h.manager.create({ name: "Broken", prompt: "Never load", botId: "maus-1", schedule });
  const read = () => (JSON.parse(readFileSync(h.options.file!, "utf8")) as { routines: Array<{ id: string; schedule: { anchorAt?: number } }> });
  const stored = read();
  stored.routines[0]!.schedule.anchorAt = Number.MAX_SAFE_INTEGER;
  writeFileSync(h.options.file!, JSON.stringify(stored));

  const reloaded = new RoutineManager(h.options);
  expect(reloaded.listRoutines()).toEqual([]);
  reloaded.create({ name: "Added later", prompt: "Unrelated write", botId: "maus-1", schedule });
  expect(read().routines.find((routine) => routine.id === broken.id)).toEqual(stored.routines[0]);
  expect(new RoutineManager(h.options).listRoutines().map((routine) => routine.name)).toEqual(["Added later"]);
});

it.each(["error", "tool_error"])(
  "preserves the detailed runtime error when a turn ends with generic %s",
  async (stopReason) => {
    const h = harness();
    const routine = h.manager.create({
      name: "Broken report",
      prompt: "Write the report",
      botId: "maus-failed",
      schedule: { type: "once", at: new Date(2026, 7, 17, 8, 1).getTime() },
    });
    h.setNow(routine.nextRunAt!);
    await h.manager.tick();

    const base = {
      provider: "fake",
      threadId: "thread-1",
      createdAt: new Date().toISOString(),
    };
    h.manager.handleRuntimeEvent({
      ...base,
      eventId: "runtime-error",
      type: "runtime.error",
      message: "model-call limit reached before a final response",
    });
    h.manager.handleRuntimeEvent({
      ...base,
      eventId: "turn-completed",
      type: "turn.completed",
      ok: false,
      stopReason,
    });

    expect(h.manager.listRuns()[0]).toMatchObject({
      status: "failed",
      error: "model-call limit reached before a final response",
    });
  },
);

describe("deleting a routine", () => {
  const finish = (h: ReturnType<typeof harness>, threadId: string, ok: boolean) => h.manager.handleRuntimeEvent({
    eventId: `${threadId}-done`, provider: "fake", threadId, createdAt: new Date().toISOString(),
    type: "turn.completed", ok, ...(ok ? {} : { stopReason: "provider crashed" }),
  });
  const needsYou = (h: ReturnType<typeof harness>) => h.manager.listRuns().some((run) => isRoutineProblemRun(run) && !run.seenAt);
  const nextRunAt = (h: ReturnType<typeof harness>, id: string) => h.manager.listRoutines().find((routine) => routine.id === id)!.nextRunAt!;

  /** A daily routine with a seen failure, a completion, an unseen failure and an unseen miss, beside a kept routine's unseen failure. */
  async function history() {
    const h = harness();
    const doomed = h.manager.create({
      name: "Doomed daily", prompt: "Check it", botId: "maus-1",
      schedule: { type: "daily", time: "08:05", weekdays: [0, 1, 2, 3, 4, 5, 6] },
    });
    h.setNow(nextRunAt(h, doomed.id));
    await h.manager.tick();
    finish(h, "thread-1", false);
    const seenFailure = h.manager.listRuns()[0]!;
    h.manager.markSeen(seenFailure.id);
    h.setNow(nextRunAt(h, doomed.id));
    await h.manager.tick();
    finish(h, "thread-2", true);
    h.setNow(nextRunAt(h, doomed.id));
    await h.manager.tick();
    finish(h, "thread-3", false);
    h.setNow(nextRunAt(h, doomed.id) + 13 * 60 * 60_000);
    await h.manager.tick();
    const kept = h.manager.create({
      name: "Kept report", prompt: "Write it", botId: "maus-2",
      schedule: { type: "once", at: h.options.now!() + 60_000 },
    });
    h.setNow(kept.nextRunAt!);
    await h.manager.tick();
    finish(h, "thread-4", false);
    const statuses = (name: string) => h.manager.listRuns().filter((run) => run.routineName === name)
      .sort((a, b) => a.scheduledFor - b.scheduledFor).map((run) => run.status);
    expect(statuses("Doomed daily")).toEqual(["failed", "completed", "failed", "missed"]);
    expect(statuses("Kept report")).toEqual(["failed"]);
    return { h, doomed, kept, seenFailure };
  }

  it("resolves its unseen failed and missed runs in the same mutation, and leaves every other run alone", async () => {
    const { h, doomed, seenFailure } = await history();
    const seenAt = h.manager.listRuns().find((run) => run.id === seenFailure.id)!.seenAt!;
    h.emitted.length = 0;
    const stampAt = h.options.now!() + 60_000;
    h.setNow(stampAt);

    expect(h.manager.remove(doomed.id)).toBe(true);

    const doomedRuns = h.manager.listRuns().filter((run) => run.routineName === "Doomed daily")
      .sort((a, b) => a.scheduledFor - b.scheduledFor);
    expect(doomedRuns.map((run) => [run.status, run.seenAt])).toEqual([
      ["failed", seenAt], ["completed", undefined], ["failed", stampAt], ["missed", stampAt],
    ]);
    const kept = h.manager.listRuns().find((run) => run.routineName === "Kept report")!;
    expect(kept.seenAt).toBeUndefined();
    const runFrames = h.emitted.filter((frame) => frame.kind === "routine.run").map((frame) => frame.run as RoutineRun);
    expect(runFrames.map((run) => [run.status, run.seenAt])).toEqual(
      expect.arrayContaining([["failed", stampAt], ["missed", stampAt]]),
    );
    expect(runFrames).toHaveLength(2);
    expect(h.emitted.some((frame) => frame.kind === "routine.deleted" && frame.routineId === doomed.id)).toBe(true);
    const reloaded = new RoutineManager(h.options).listRuns().filter((run) => run.routineName === "Doomed daily");
    expect(reloaded.filter((run) => isRoutineProblemRun(run) && !run.seenAt)).toEqual([]);
  });

  it("turns the Routines indicator off when the deleted routine held the only unseen problems", async () => {
    const { h, doomed, kept } = await history();
    h.manager.markSeen(h.manager.listRuns().find((run) => run.routineName === "Kept report")!.id);
    expect(needsYou(h)).toBe(true);
    h.manager.remove(doomed.id);
    expect(needsYou(h)).toBe(false);
    expect(h.manager.listRoutines().map((routine) => routine.id)).toEqual([kept.id]);
  });

  it("keeps its runs unseen when the delete cannot be saved", async () => {
    const { h, doomed } = await history();
    h.emitted.length = 0;
    const save = vi.spyOn(h.manager as unknown as { save(): void }, "save").mockImplementationOnce(() => { throw new Error("fixture disk full"); });
    expect(() => h.manager.remove(doomed.id)).toThrow("fixture disk full");
    save.mockRestore();
    expect(h.manager.listRoutines().some((routine) => routine.id === doomed.id)).toBe(true);
    expect(h.manager.listRuns().filter((run) => run.routineName === "Doomed daily" && isRoutineProblemRun(run) && !run.seenAt)).toHaveLength(2);
    expect(h.emitted).toHaveLength(0);
  });
});
