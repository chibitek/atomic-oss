import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createRoutineWakeHold, rememberRoutineWake, routineWakeDecision, routineWakeSettings } from "./routine-wake.mjs";

test("the hold is on only when enabled, plugged in, and the server says a routine is due or running", () => {
  const due = { hold: true, reason: "due", at: 1_700_000_000_000 };
  assert.deepEqual(routineWakeDecision({ enabled: true, onBattery: false, status: due }), { hold: true, reason: "due", at: 1_700_000_000_000 });
  assert.deepEqual(routineWakeDecision({ enabled: true, onBattery: false, status: { hold: true, reason: "running" } }), { hold: true, reason: "running", at: null });
  assert.deepEqual(routineWakeDecision({ enabled: true, onBattery: false, status: { hold: false } }), { hold: false, reason: "idle", at: null });
  assert.deepEqual(routineWakeDecision({ enabled: true, onBattery: false, status: null }), { hold: false, reason: "idle", at: null });
  assert.deepEqual(routineWakeDecision({ enabled: true, onBattery: true, status: due }), { hold: false, reason: "battery", at: null });
  assert.deepEqual(routineWakeDecision({ enabled: false, onBattery: false, status: due }), { hold: false, reason: "off", at: null });
});

test("the toggle is on until switched off, and survives a reread", () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-routine-wake-"));
  try {
    assert.deepEqual(routineWakeSettings(dir), { keepAwake: true });
    rememberRoutineWake(dir, false);
    assert.deepEqual(routineWakeSettings(dir), { keepAwake: false });
    rememberRoutineWake(dir, true);
    assert.deepEqual(routineWakeSettings(dir), { keepAwake: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("one assertion is taken while a hold is warranted and released when it is not, or on stop", async () => {
  const calls = [];
  let nextId = 1;
  const started = new Set();
  const blocker = {
    start(type) { const id = nextId++; started.add(id); calls.push(["start", type, id]); return id; },
    stop(id) { started.delete(id); calls.push(["stop", id]); },
    isStarted: (id) => started.has(id),
  };
  let status = { hold: true, reason: "due", at: 42 };
  let onBattery = false;
  let keepAwake = true;
  const hold = createRoutineWakeHold({
    fetchStatus: async () => status,
    isOnBattery: () => onBattery,
    blocker,
    settings: () => ({ keepAwake }),
    log() {},
    pollMs: 60_000,
  });

  assert.deepEqual(await hold.poll(), { hold: true, reason: "due", at: 42, keepAwake: true, onBattery: false });
  assert.equal(hold.holding(), true);
  // a second warranted poll takes no second assertion
  await hold.poll();
  assert.deepEqual(calls, [["start", "prevent-app-suspension", 1]]);

  // unplugged: released; plugged back in: taken again
  onBattery = true;
  assert.equal((await hold.poll()).reason, "battery");
  assert.equal(hold.holding(), false);
  onBattery = false;
  await hold.poll();
  assert.equal(hold.holding(), true);

  // the server going away releases; the toggle going off releases
  status = null;
  assert.equal((await hold.poll()).reason, "idle");
  assert.equal(hold.holding(), false);
  status = { hold: true, reason: "running" };
  keepAwake = false;
  assert.equal((await hold.poll()).reason, "off");
  assert.equal(hold.holding(), false);

  keepAwake = true;
  await hold.poll();
  assert.equal(hold.holding(), true);
  hold.stop();
  assert.equal(hold.holding(), false);
  assert.deepEqual(calls.at(-1), ["stop", 3]);
});

test("an in-flight poll that resolves after stop() does not re-acquire powerSaveBlocker", async () => {
  const calls = [];
  let nextId = 1;
  const started = new Set();
  const blocker = {
    start(type) { const id = nextId++; started.add(id); calls.push(["start", type, id]); return id; },
    stop(id) { started.delete(id); calls.push(["stop", id]); },
    isStarted: (id) => started.has(id),
  };
  let resolveFetch;
  const hold = createRoutineWakeHold({
    fetchStatus: () => new Promise((resolve) => { resolveFetch = resolve; }),
    isOnBattery: () => false,
    blocker,
    settings: () => ({ keepAwake: true }),
    log() {},
    pollMs: 60_000,
  });

  hold.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(typeof resolveFetch, "function");
  hold.stop();
  assert.equal(hold.holding(), false);

  resolveFetch({ hold: true, reason: "due", at: 99 });
  await new Promise((r) => setImmediate(r));

  assert.equal(hold.holding(), false);
  assert.deepEqual(calls, []);
  assert.equal(hold.state().reason, "stopped");
});

test("a stale poll from before stop() and restart does not clobber the restarted hold", async () => {
  const calls = [];
  let nextId = 1;
  const started = new Set();
  const blocker = {
    start(type) { const id = nextId++; started.add(id); calls.push(["start", type, id]); return id; },
    stop(id) { started.delete(id); calls.push(["stop", id]); },
    isStarted: (id) => started.has(id),
  };
  const resolvers = [];
  const hold = createRoutineWakeHold({
    fetchStatus: () => new Promise((resolve) => { resolvers.push(resolve); }),
    isOnBattery: () => false,
    blocker,
    settings: () => ({ keepAwake: true }),
    log() {},
    pollMs: 60_000,
  });

  hold.start();
  await new Promise((r) => setImmediate(r));
  hold.stop();
  hold.start();
  await new Promise((r) => setImmediate(r));
  assert.equal(resolvers.length, 2);

  // Fresh poll says idle; stale first poll says due.
  resolvers[1]({ hold: false });
  await new Promise((r) => setImmediate(r));
  assert.equal(hold.holding(), false);

  resolvers[0]({ hold: true, reason: "due", at: 100 });
  await new Promise((r) => setImmediate(r));
  assert.equal(hold.holding(), false);
  assert.deepEqual(calls, []);

  hold.stop();
});
