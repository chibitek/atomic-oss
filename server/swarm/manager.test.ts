import { afterEach, describe, expect, it } from "vitest";

import type { SwarmCardData } from "../../shared/swarm.ts";
import { swarmParallel, SWARM_MAX_PARTS } from "./limits.ts";
import { createSwarmManager, mergePrompt, PART_MAX_RESTARTS, type SwarmManagerDeps, type SwarmTurnOutcome } from "./manager.ts";
import { openSwarmStore, type SwarmPart, type SwarmStore } from "./store.ts";

const GIB = 1024 ** 3;
const ok = (text: string): SwarmTurnOutcome => ({ ok: true, text });
const items = (count: number) => Array.from({ length: count }, (_, index) => `Company ${index + 1}`);
const refusal = (code: string) => Object.assign(new Error(`refused: ${code}`), { code });
const settled = () => new Promise((resolve) => setImmediate(resolve));
const cleanups: Array<() => void> = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

function fresh(input: { parallel?: number; store?: SwarmStore } = {}) {
  const store = input.store ?? openSwarmStore(":memory:");
  const world = { parallel: input.parallel ?? 3, room: (_running: number): boolean => true, held: false, blocked: null as string | null, mergeBusy: false, refuse: null as unknown, botGone: false };
  const started: Array<{ part: SwarmPart & { threadId: string }; text: string; done: (outcome: SwarmTurnOutcome) => void }> = [];
  const merges: Array<{ text: string; done: (outcome: SwarmTurnOutcome) => void }> = [];
  const stopped: string[] = [], filed: string[] = [], posted: SwarmPart[][] = [], drawn: SwarmCardData[] = [];
  let threads = 0, tries = 0;
  const deps: SwarmManagerDeps = {
    store, parallel: () => world.parallel, hasRoom: (running) => world.room(running), held: () => world.held, blocked: () => world.blocked,
    openThread: () => (world.botGone ? null : `thread-${++threads}`),
    startPart: async (_swarm, part, text, done) => { tries += 1; if (world.refuse) throw world.refuse; started.push({ part, text, done }); },
    partDone: (_swarm, threadId) => { filed.push(threadId); },
    stopThread: (_swarm, threadId) => { stopped.push(threadId); },
    startMerge: async (_swarm, text, done) => { if (world.mergeBusy) return false; merges.push({ text: text(), done }); return true; },
    draw: (swarm, card) => { drawn.push(card); return swarm.cardMessageId ?? "card-1"; },
    postParts: (_swarm, parts) => { posted.push(parts); },
    now: () => 1_700_000_000_000, log: () => {},
  };
  const manager = createSwarmManager(deps);
  cleanups.push(() => { try { manager.close(); } catch { /* a test shares one store between managers */ } });
  const propose = (list: readonly string[]) => {
    const card = manager.propose({ botId: "bot", threadId: "parent", task: "Research companies", instructions: "Find founders.", items: list });
    if ("refused" in card) throw new Error(card.refused);
    return card.swarmId;
  };
  return { store, manager, world, started, merges, stopped, filed, posted, drawn, propose, tries: () => tries, last: () => drawn.at(-1)! };
}

describe("how many parts run at once", () => {
  it("is the person's number, held to the ceiling, else follows the memory installed", () => {
    expect(swarmParallel(4, 8 * GIB)).toBe(4);
    expect(swarmParallel(99, 8 * GIB)).toBe(25);
    expect(swarmParallel(undefined, 8 * GIB)).toBe(2);
    expect(swarmParallel(undefined, 24 * GIB)).toBe(6);
    expect(swarmParallel(undefined, 128 * GIB)).toBe(10);
  });
});

describe("a swarm", () => {
  it("runs nothing until Run, then every item in a thread of its own", () => {
    const one = fresh();
    const id = one.propose(items(3));
    expect(one.last()).toMatchObject({ phase: "preview", total: 3, sample: items(3) });
    expect(one.started).toHaveLength(0);
    one.manager.run(id);
    expect(one.last().counts).toMatchObject({ queued: 0, running: 3 });
    expect(one.started.map((run) => run.part.item)).toEqual(items(3));
    expect(new Set(one.started.map((run) => run.part.threadId)).size).toBe(3);
    expect(one.started[0]!.text).toContain("Find founders.");
    expect(one.started[0]!.text).toContain("This part: Company 1");
    expect(one.manager.laneOwned("thread-1")).toBe(true);
    expect(one.manager.run(id)).toEqual({ refused: "This swarm has already started." });
  });

  it("refuses a list of one, and cuts a list past the limit while saying how many were asked for", () => {
    const one = fresh();
    expect(one.manager.propose({ botId: "bot", threadId: "parent", task: "x", instructions: "", items: ["one", "  "] })).toHaveProperty("refused");
    one.propose(items(SWARM_MAX_PARTS + 20));
    expect(one.last()).toMatchObject({ total: SWARM_MAX_PARTS, requested: SWARM_MAX_PARTS + 20 });
  });

  it("changes a preview only", () => {
    const one = fresh();
    const id = one.propose(items(3));
    expect(one.manager.edit(id, { instructions: "Shorter.", items: ["A", "B"] })).toMatchObject({ total: 2 });
    expect(one.manager.view(id)).toMatchObject({ instructions: "Shorter.", items: ["A", "B"] });
    one.manager.run(id);
    expect(one.manager.edit(id, { items: ["C", "D"] })).toEqual({ refused: "This swarm already ran." });
  });

  it("never runs more at once than the limit, and merges once when all have ended", async () => {
    const one = fresh({ parallel: 2 });
    const id = one.propose(items(5));
    one.manager.run(id);
    for (let index = 0; index < 5; index += 1) {
      expect(one.store.get(id)!.counts.running).toBeLessThanOrEqual(2);
      one.started[index]!.done(index === 1 ? { ok: false, text: "It broke." } : ok(`Result ${index + 1}`));
    }
    expect(one.merges).toHaveLength(1);
    expect(one.merges[0]!.text).toContain("Result 5");
    expect(one.merges[0]!.text).toContain("- Company 2: It broke.");
    expect(one.filed).toHaveLength(4);
    one.merges[0]!.done(ok("One result."));
    expect(one.last()).toMatchObject({ phase: "done", counts: { done: 4, failed: 1 }, failed: [{ title: "Company 2", reason: "It broke." }] });
    expect(one.posted).toHaveLength(0);
  });

  it("starts nothing while this computer has no room, and carries on when it has", () => {
    const one = fresh();
    const id = one.propose(items(2));
    one.world.room = () => false;
    one.manager.run(id);
    expect(one.started).toHaveLength(0);
    one.world.room = () => true;
    one.manager.pump();
    expect(one.started).toHaveLength(2);
  });

  it("runs one part at a time while memory is tight, rather than none", () => {
    const one = fresh();
    one.world.room = (running) => running === 0;
    one.manager.run(one.propose(items(3)));
    expect(one.started).toHaveLength(1);
    one.started[0]!.done(ok("Fact."));
    expect(one.started).toHaveLength(2);
  });

  it("posts the parts as they came when the merge writes nothing", () => {
    const one = fresh();
    one.manager.run(one.propose(items(2)));
    one.started.forEach((run) => run.done(ok("Fact.")));
    one.merges[0]!.done({ ok: false, text: "" });
    expect(one.posted[0]).toHaveLength(2);
    expect(one.last().phase).toBe("done");
  });

  it("waits for a busy chat before it merges", async () => {
    const one = fresh();
    one.world.mergeBusy = true;
    one.manager.run(one.propose(items(2)));
    one.started.forEach((run) => run.done(ok("Fact.")));
    await settled();
    expect(one.last().phase).toBe("merging");
    one.world.mergeBusy = false;
    one.manager.pump();
    expect(one.merges).toHaveLength(1);
  });

  it("keeps what is done on Cancel all, stops what runs and merges nothing", () => {
    const one = fresh({ parallel: 2 });
    const id = one.propose(items(4));
    one.manager.run(id);
    one.started[0]!.done(ok("Fact."));
    one.manager.cancel(id);
    expect(one.stopped).toEqual(["thread-2", "thread-3"]);
    one.started[1]!.done({ ok: false, text: "stopped" });
    one.started[2]!.done({ ok: false, text: "stopped" });
    expect(one.last()).toMatchObject({ phase: "cancelled", counts: { queued: 0, running: 0, done: 1, failed: 0, cancelled: 3 } });
    expect(one.merges).toHaveLength(0);
  });

  it("runs only the failed parts again on Retry, and merges again", () => {
    const one = fresh();
    const id = one.propose(items(2));
    one.manager.run(id);
    one.started[0]!.done(ok("Fact."));
    one.started[1]!.done({ ok: false, text: "It broke." });
    one.merges[0]!.done(ok("One result."));
    one.manager.retryFailed(id);
    expect(one.started).toHaveLength(3);
    one.started[2]!.done(ok("Fixed."));
    expect(one.merges[1]!.text).toContain("Fixed.");
  });
});

describe("a bot that cannot take a part", () => {
  it("is paused: running parts go back in line without failing, and run in the same threads on Resume", () => {
    const one = fresh({ parallel: 2 });
    const id = one.propose(items(3));
    one.manager.run(id);
    one.world.held = true;
    one.started[0]!.done({ ok: false, text: "This turn was stopped." });
    one.started[1]!.done({ ok: false, text: "This turn was stopped." });
    one.manager.pump();
    expect(one.started).toHaveLength(2);
    expect(one.store.get(id)!.counts).toMatchObject({ queued: 3, failed: 0 });
    one.world.held = false;
    one.manager.pump();
    expect(one.started.slice(2).map((run) => run.part.threadId)).toEqual(["thread-1", "thread-2"]);
  });

  it("is paused while it merges: the merge runs again on Resume", () => {
    const one = fresh();
    one.manager.run(one.propose(items(2)));
    one.started.forEach((run) => run.done(ok("Fact.")));
    one.world.held = true;
    one.merges[0]!.done({ ok: false, text: "This turn was stopped." });
    one.manager.pump();
    expect(one.merges).toHaveLength(1);
    one.world.held = false;
    one.manager.pump();
    expect(one.merges).toHaveLength(2);
    expect(one.posted).toHaveLength(0);
  });

  it("is refused for a passing reason: one try each tick, never a burnt part", async () => {
    const one = fresh({ parallel: 1 });
    const id = one.propose(items(2));
    one.world.refuse = refusal("thread_busy");
    one.manager.run(id);
    await settled();
    expect(one.tries()).toBe(1);
    for (let tick = 0; tick < 10; tick += 1) { one.manager.pump(); await settled(); }
    expect(one.tries()).toBe(11);
    expect(one.store.get(id)!.counts).toMatchObject({ queued: 2, failed: 0 });
    one.world.refuse = null;
    one.manager.pump();
    expect(one.started).toHaveLength(1);
  });

  it("is at the spend limit: the rest fail with that reason and no thread opens", () => {
    const one = fresh();
    const id = one.propose(items(40));
    one.world.blocked = "The spend limit is reached.";
    one.manager.run(id);
    expect(one.tries()).toBe(0);
    expect(one.store.get(id)!.counts).toMatchObject({ queued: 0, running: 0, failed: 40 });
    expect(one.manager.view(id)!.parts.every((part) => !part.threadId && part.error?.includes("The spend limit is reached."))).toBe(true);
    expect(one.merges).toHaveLength(0);
    expect(one.last().phase).toBe("done");
    one.world.blocked = null;
    one.manager.retryFailed(id);
    expect(one.started).toHaveLength(3);
  });

  it("cannot start any part: three misses in a row stop the rest", async () => {
    const one = fresh({ parallel: 1 });
    const id = one.propose(items(50));
    one.world.refuse = new Error("No engine is signed in.");
    one.manager.run(id);
    await expect.poll(() => one.last().phase).toBe("done");
    expect(one.tries()).toBe(3);
    expect(one.store.get(id)!.counts.failed).toBe(50);
  });

  it("is gone: the swarm ends instead of waiting for ever", () => {
    const one = fresh();
    one.world.botGone = true;
    one.manager.run(one.propose(items(5)));
    expect(one.last()).toMatchObject({ phase: "done", counts: { failed: 5 } });
  });
});

describe("a restart", () => {
  it("puts running parts back in line, and fails one that restarts keep cutting off", () => {
    const store = openSwarmStore(":memory:");
    const first = fresh({ store });
    const id = first.propose(items(2));
    first.manager.run(id);
    for (let restart = 0; restart < PART_MAX_RESTARTS; restart += 1) {
      const next = fresh({ store });
      next.manager.recover();
      expect(next.started).toHaveLength(2);
    }
    const last = fresh({ store });
    last.manager.recover();
    expect(last.started).toHaveLength(0);
    expect(store.get(id)!.counts.failed).toBe(2);
  });

  it("leaves a preview a preview", () => {
    const store = openSwarmStore(":memory:");
    const id = fresh({ store }).propose(items(2));
    const next = fresh({ store });
    next.manager.recover();
    expect(next.started).toHaveLength(0);
    expect(store.get(id)!.phase).toBe("preview");
  });
});

it("holds what the merge reads to one size, however many parts there are", () => {
  const part = (seq: number) => ({ swarmId: "s", seq, item: "x", title: `Part ${seq}`, status: "done", result: "y".repeat(12_000) }) as SwarmPart;
  expect(mergePrompt({ task: "t" }, Array.from({ length: 200 }, (_, seq) => part(seq)), []).length).toBeLessThan(160_000);
});

it("takes a credential out of what a bot proposes before it is saved", () => {
  const one = fresh();
  const secret = `ghp_${"a1B2".repeat(9)}`;
  const id = one.propose([`Use ${secret}`, "Other"]);
  expect(JSON.stringify([one.manager.view(id), one.last()])).not.toContain(secret);
});
