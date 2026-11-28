import assert from "node:assert/strict";
import test from "node:test";

import { UTILITY_SERVER_SHUTDOWN_MESSAGE, createUtilityServerStop } from "./utility-server-stop.mjs";

function harness({ platform = "win32", postThrows = false } = {}) {
  const exits = new WeakMap();
  const timers = [];
  const events = [];
  let resolveExit;
  const proc = {
    postMessage(message) {
      if (postThrows) throw new Error("port closed");
      events.push(["message", message]);
    },
    kill() { events.push(["kill"]); },
  };
  exits.set(proc, new Promise((resolve) => { resolveExit = resolve; }));
  const stop = createUtilityServerStop({
    exits,
    platform,
    defaultTimeoutMs: 6_500,
    hardKillWaitMs: 2_000,
    setTimer(fn, ms) {
      const timer = { fn, ms, cleared: false };
      timers.push(timer);
      return timer;
    },
    clearTimer(timer) { if (timer) timer.cleared = true; },
  });
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  const fire = async (index) => { timers[index].fn(); await settle(); };
  return { proc, stop, timers, events, exit: () => resolveExit(), settle, fire };
}

const kills = (events) => events.filter(([kind]) => kind === "kill").length;

test("Windows: asks over the parent port and does not kill a child that exits in time", async () => {
  const h = harness();
  const stopped = h.stop(h.proc);
  await h.settle();
  assert.deepEqual(h.events, [["message", { type: UTILITY_SERVER_SHUTDOWN_MESSAGE }]]);
  assert.equal(h.timers[0].ms, 6_500);
  h.exit();
  assert.equal(await stopped, true);
  assert.equal(kills(h.events), 0);
});

test("Windows: kills only after the budget, exactly once, then reports the outcome", async () => {
  const h = harness();
  const stopped = h.stop(h.proc);
  await h.settle();
  assert.equal(kills(h.events), 0);
  await h.fire(0);
  assert.equal(kills(h.events), 1);
  assert.equal(h.timers[1].ms, 2_000);
  h.exit();
  assert.equal(await stopped, true);
  assert.equal(kills(h.events), 1);
});

test("Windows: a child that survives the kill is reported as not stopped, without a second kill", async () => {
  const h = harness();
  const stopped = h.stop(h.proc);
  await h.settle();
  await h.fire(0);
  await h.fire(1);
  assert.equal(await stopped, false);
  assert.equal(kills(h.events), 1);
});

test("Windows: with no port to ask on, the kill is immediate and single", async () => {
  const h = harness({ postThrows: true });
  const stopped = h.stop(h.proc);
  await h.settle();
  assert.deepEqual(h.events, [["kill"]]);
  await h.fire(0);
  assert.equal(await stopped, false);
  assert.equal(kills(h.events), 1);
});

test("POSIX: the message and SIGTERM go together, and the budget is not followed by a second kill", async () => {
  const h = harness({ platform: "darwin" });
  const stopped = h.stop(h.proc);
  await h.settle();
  assert.deepEqual(h.events, [["message", { type: UTILITY_SERVER_SHUTDOWN_MESSAGE }], ["kill"]]);
  await h.fire(0);
  assert.equal(await stopped, false);
  assert.equal(kills(h.events), 1);
});

test("concurrent stops of one child share a single request and a single kill", async () => {
  const h = harness();
  const first = h.stop(h.proc);
  const second = h.stop(h.proc);
  await h.settle();
  assert.equal(h.events.length, 1);
  await h.fire(0);
  h.exit();
  assert.deepEqual(await Promise.all([first, second]), [true, true]);
  assert.equal(kills(h.events), 1);
});

test("no child is already stopped; an untracked child cannot be confirmed", async () => {
  const h = harness();
  assert.equal(await h.stop(null), true);
  assert.equal(await h.stop({ postMessage() {}, kill() { throw new Error("must not be called"); } }), false);
});
