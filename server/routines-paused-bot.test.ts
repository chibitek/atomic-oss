import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

import { RoutineManager } from "./routines.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function harness() {
  const dir = mkdtempSync(join(tmpdir(), "atomic-paused-routines-"));
  dirs.push(dir);
  const clock = { now: new Date(2026, 7, 17, 8, 0).getTime(), held: true };
  const failed = vi.fn(), deferred = vi.fn(), startTurn = vi.fn(async () => {});
  let task = 0;
  const manager = new RoutineManager({
    file: join(dir, "routines.json"), now: () => clock.now, botState: () => "ready", held: () => clock.held,
    createTask: () => ({ threadId: `thread-${++task}` }), startTurn, onRunFailed: failed, onRunDeferred: deferred,
  });
  return { manager, clock, failed, deferred, startTurn };
}

it("skips a paused bot's recurring runs without failing them, and runs again once it is resumed", async () => {
  const { manager, clock, failed, startTurn } = harness();
  const routine = manager.create({ name: "Hourly", prompt: "Check.", botId: "ada", enabled: true, schedule: { type: "interval", everyMinutes: 60, anchorAt: clock.now + 3_600_000 } });
  clock.now += 3_600_000;
  await manager.tick();
  expect(startTurn).not.toHaveBeenCalled();
  expect(failed).not.toHaveBeenCalled();
  expect(manager.listRoutines().find(({ id }) => id === routine.id)).toMatchObject({ enabled: true, skippedRuns: 1 });
  clock.held = false;
  clock.now += 3_600_000;
  await manager.tick();
  expect(startTurn).toHaveBeenCalledTimes(1);
});

it("keeps a one-time run waiting until its bot is resumed", async () => {
  const { manager, clock, failed, deferred, startTurn } = harness();
  manager.create({ name: "Once", prompt: "Send it.", botId: "ada", enabled: true, schedule: { type: "once", at: clock.now + 60_000 } });
  clock.now += 3_600_000;
  await manager.tick();
  expect(startTurn).not.toHaveBeenCalled();
  clock.held = false;
  await manager.tick();
  expect(startTurn).toHaveBeenCalledTimes(1);
  expect(failed).not.toHaveBeenCalled();
  expect(deferred).not.toHaveBeenCalled();
});
