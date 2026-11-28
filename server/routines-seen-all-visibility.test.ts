import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { RoutineManager, type RoutineManagerOptions } from "./routines.ts";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function harness(start = new Date(2026, 7, 17, 8, 0, 0).getTime()) {
  let now = start;
  let task = 0;
  const dir = mkdtempSync(join(tmpdir(), "omb-routines-seen-all-"));
  dirs.push(dir);
  const options: RoutineManagerOptions = {
    file: join(dir, "routines.json"),
    now: () => now,
    botState: () => "ready",
    createTask: () => ({ threadId: `thread-${++task}` }),
    startTurn: async () => {},
  };
  return {
    manager: new RoutineManager(options),
    options,
    setNow(value: number) { now = value; },
  };
}

async function failRoutine(h: ReturnType<typeof harness>, name: string, botId: string, at: number) {
  const routine = h.manager.create({
    name,
    prompt: "Write the report",
    botId,
    schedule: { type: "once", at },
  });
  h.setNow(routine.nextRunAt!);
  await h.manager.tick();
  const run = h.manager.listRuns().find((candidate) => candidate.routineName === name);
  h.manager.handleRuntimeEvent({
    eventId: `event-${name}`, provider: "fake", threadId: run!.threadId!,
    createdAt: new Date().toISOString(), type: "turn.completed", ok: false, stopReason: "provider crashed",
  });
}

describe("markAllSeen visibility predicate", () => {
  it("stamps and returns only the runs the predicate admits", async () => {
    const h = harness();
    await failRoutine(h, "Visible report", "visible-bot", new Date(2026, 7, 17, 8, 1).getTime());
    await failRoutine(h, "Hidden report", "hidden-bot", new Date(2026, 7, 17, 8, 2).getTime());

    const stampAt = new Date(2026, 7, 18, 8, 0).getTime();
    h.setNow(stampAt);
    const stamped = h.manager.markAllSeen((run) => run.botId === "visible-bot");
    expect(stamped.map((run) => run.routineName)).toEqual(["Visible report"]);
    expect(stamped[0]).toMatchObject({ seenAt: stampAt });

    const byName = new Map(h.manager.listRuns().map((run) => [run.routineName, run]));
    expect(byName.get("Visible report")!.seenAt).toBe(stampAt);
    expect(byName.get("Hidden report")!.seenAt).toBeUndefined();

    const reloaded = new Map(new RoutineManager(h.options).listRuns().map((run) => [run.routineName, run]));
    expect(reloaded.get("Visible report")!.seenAt).toBe(stampAt);
    expect(reloaded.get("Hidden report")!.seenAt).toBeUndefined();
  });

  it("returns empty without saving when the predicate admits no unseen problem run", async () => {
    const h = harness();
    await failRoutine(h, "Hidden report", "hidden-bot", new Date(2026, 7, 17, 8, 1).getTime());
    expect(h.manager.markAllSeen(() => false)).toEqual([]);
    expect(h.manager.listRuns()[0]!.seenAt).toBeUndefined();
  });

  it("still stamps everything when no predicate is given", async () => {
    const h = harness();
    await failRoutine(h, "Visible report", "visible-bot", new Date(2026, 7, 17, 8, 1).getTime());
    await failRoutine(h, "Hidden report", "hidden-bot", new Date(2026, 7, 17, 8, 2).getTime());

    const stampAt = new Date(2026, 7, 18, 8, 0).getTime();
    h.setNow(stampAt);
    const stamped = h.manager.markAllSeen();
    expect(stamped.map((run) => run.routineName).sort()).toEqual(["Hidden report", "Visible report"]);
    for (const run of h.manager.listRuns()) expect(run.seenAt).toBe(stampAt);
  });
});
