import { describe, expect, it } from "vitest";
import { planReadyBacklog, type SweepTask } from "./ready-sweep.ts";
import { OLDER_ITEM_MS, olderDisposition, readyBadgeCount, readyQueue, splitOlder } from "../shared/ready-queue.ts";

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60 * 1000;
const task = (id: string, extra: Partial<SweepTask> = {}): SweepTask => ({ threadId: id, title: id, createdAt: NOW - 100 * DAY, ...extra });
const ready = (id: string, ageDays: number, extra: Partial<SweepTask> = {}) =>
  task(id, { readyResult: { id: `r-${id}`, at: NOW - ageDays * DAY }, unread: true, ...extra });
const waiting = (id: string, ageDays: number) => task(id, { activity: "waiting-on-you", updatedAt: NOW - ageDays * DAY });

describe("30-day rule", () => {
  it("keeps anything 30 days old or newer", () => {
    expect(olderDisposition(ready("a", 30), NOW)).toBe("keep");
    expect(olderDisposition(ready("b", 1), NOW)).toBe("keep");
    expect(OLDER_ITEM_MS).toBe(30 * DAY);
  });
  it("auto-closes a finished unreviewed result older than 30 days", () => {
    expect(olderDisposition(ready("a", 31), NOW)).toBe("auto-close");
  });
  it("rolls up, never closes, an old approval or question", () => {
    expect(olderDisposition(waiting("w", 45), NOW)).toBe("roll-up");
  });
  it("leaves working, idle, archived and routine threads alone", () => {
    expect(olderDisposition(task("i"), NOW)).toBe("keep");
    expect(olderDisposition(task("k", { busy: true, updatedAt: NOW - 60 * DAY }), NOW)).toBe("keep");
    expect(olderDisposition(ready("z", 60, { archivedAt: 1 }), NOW)).toBe("keep");
    expect(olderDisposition(ready("r", 60, { routineRunId: "run" }), NOW)).toBe("keep");
  });
  it("uses the result time, not the thread's creation time", () => {
    expect(olderDisposition(ready("n", 2, { createdAt: NOW - 400 * DAY }), NOW)).toBe("keep");
  });
  it("splits old waiting items into one older group", () => {
    const { recent, older } = splitOlder(readyQueue([waiting("w1", 40), waiting("w2", 50), waiting("w3", 1), ready("r1", 2)]), NOW);
    expect(older.map(t => t.threadId).sort()).toEqual(["w1", "w2"]);
    expect(recent.map(t => t.threadId).sort()).toEqual(["r1", "w3"]);
  });
});

describe("readyBadgeCount", () => {
  it("counts waiting and ready only, skips archived and idle conversations", () => {
    const threads = [ready("a", 1), ready("b", 5), waiting("c", 1), task("idle"), ready("old", 3, { archivedAt: 1 }),
      task("busy", { busy: true })];
    expect(readyBadgeCount(threads, NOW)).toBe(3);
  });
  it("counts all older waiting items as one, and excludes stale finished results", () => {
    expect(readyBadgeCount([waiting("w1", 40), waiting("w2", 90), ready("stale", 40), ready("fresh", 1)], NOW)).toBe(2);
  });
  it("reproduces the 804 shape: a pile of archived and idle threads adds nothing", () => {
    const pile = [
      ...Array.from({ length: 400 }, (_, i) => task(`arch${i}`, { archivedAt: 1 })),
      ...Array.from({ length: 200 }, (_, i) => task(`idle${i}`)),
      ...Array.from({ length: 4 }, (_, i) => ready(`r${i}`, 2)),
    ];
    expect(readyBadgeCount(pile, NOW)).toBe(4);
  });
});

describe("planReadyBacklog", () => {
  it("marks a result reviewed when its thread was already opened (unread false)", () => {
    const plan = planReadyBacklog([ready("a", 2, { unread: false })], NOW);
    expect(plan).toEqual([{ threadId: "a", reason: "seen", patch: { reviewedResultId: "r-a" } }]);
  });
  it("does not call a result seen in the first minutes after it lands", () => {
    expect(planReadyBacklog([ready("a", 0, { unread: false })], NOW)).toEqual([]);
  });
  it("archives, marks reviewed and stamps a stale unread result; never deletes", () => {
    const [p] = planReadyBacklog([ready("a", 35)], NOW);
    expect(p).toEqual({ threadId: "a", reason: "30-day", patch: { reviewedResultId: "r-a", archivedAt: NOW, autoClosedAt: NOW } });
  });
  it("does nothing to fresh unread results, old approvals, or already auto-closed (restored) threads", () => {
    expect(planReadyBacklog([ready("fresh", 3), waiting("w", 90), ready("restored", 60, { autoClosedAt: NOW - DAY })], NOW)).toEqual([]);
  });
  it("skips reviewed, archived and routine threads", () => {
    expect(planReadyBacklog([
      ready("rev", 60, { reviewedResultId: "r-rev" }), ready("arch", 60, { archivedAt: 1 }), ready("run", 60, { routineRunId: "x" }),
    ], NOW)).toEqual([]);
  });
});
