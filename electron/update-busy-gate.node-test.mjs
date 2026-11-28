import assert from "node:assert/strict";
import test from "node:test";

import { createHarnessBusyCheck, createIdleAutoInstall, harnessWorkInProgress } from "./update-busy-gate.mjs";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function scheduler({ busy, idle = 600, downloaded = true } = {}) {
  const calls = { install: 0, busy: 0 };
  const state = { idle, downloaded, tick: null, cleared: 0 };
  const auto = createIdleAutoInstall({
    ready: () => state.downloaded,
    idleSeconds: () => state.idle,
    busy: async () => { calls.busy += 1; return busy(); },
    install: () => { calls.install += 1; },
    setIntervalFn: (fn) => { state.tick = fn; return { unref() {} }; },
    clearIntervalFn: () => { state.cleared += 1; state.tick = null; },
  });
  const tick = async () => { state.tick?.(); await settle(); };
  return { auto, calls, state, tick };
}

test("an idle computer with idle bots installs", async () => {
  const s = scheduler({ busy: () => false });
  s.auto.schedule();
  await settle();
  assert.equal(s.calls.install, 1);
  assert.equal(s.state.tick, null);
});

test("busy bots postpone the install and it is re-checked at the idle cadence", async () => {
  let busy = true;
  const s = scheduler({ busy: () => busy });
  s.auto.schedule();
  await settle();
  await s.tick();
  assert.equal(s.calls.install, 0);
  assert.equal(s.calls.busy, 2);
  busy = false;
  await s.tick();
  assert.equal(s.calls.install, 1);
});

test("a manual install ignores busy bots and stops the timer", async () => {
  const s = scheduler({ busy: () => true });
  s.auto.schedule();
  await settle();
  assert.equal(s.calls.install, 0);
  s.auto.installNow();
  assert.equal(s.calls.install, 1);
  assert.equal(s.state.tick, null);
});

test("a busy check that fails postpones rather than installs", async () => {
  const s = scheduler({ busy: () => { throw new Error("boom"); } });
  s.auto.schedule();
  await settle();
  assert.equal(s.calls.install, 0);
});

test("a person at the keyboard is never asked about and never interrupted", async () => {
  const s = scheduler({ busy: () => false, idle: 10 });
  s.auto.schedule();
  await settle();
  assert.deepEqual(s.calls, { install: 0, busy: 0 });
});

test("an answer that arrives after the person returned, or after a manual install, installs nothing more", async () => {
  let release;
  const s = scheduler({ busy: () => new Promise((resolve) => { release = resolve; }) });
  s.auto.schedule();
  await settle();
  s.state.idle = 3;
  release(false);
  await settle();
  assert.equal(s.calls.install, 0);

  s.state.idle = 600;
  void s.tick();
  await settle();
  s.auto.installNow();
  release(false);
  await settle();
  assert.equal(s.calls.install, 1);
});

test("nothing is scheduled without a downloaded update", async () => {
  const s = scheduler({ busy: () => false, downloaded: false });
  s.auto.schedule();
  await settle();
  assert.equal(s.state.tick, null);
  assert.deepEqual(s.calls, { install: 0, busy: 0 });
});

const idleBots = { bots: [{ id: "a", tasks: [{ id: "t" }] }], groups: [{ id: "g", busyBotId: null }] };
const respond = (bodies, seen = []) => async (url, init) => {
  seen.push({ url, init });
  const body = bodies[new URL(url).pathname];
  if (body instanceof Error) throw body;
  return { ok: body !== undefined, status: body === undefined ? 500 : 200, json: async () => body };
};
const check = (bodies, { running = true, seen } = {}) => createHarnessBusyCheck({
  serverRunning: () => running,
  origin: () => "http://127.0.0.1:1",
  headers: () => ({ "X-Chibi-Desktop-Owner": "token" }),
  fetch: respond(bodies, seen),
});

test("reads bot and routine activity from the local server with the desktop owner header", async () => {
  const seen = [];
  assert.equal(await check({ "/api/bots": idleBots, "/api/routines/wake": { hold: false } }, { seen })(), false);
  assert.deepEqual(seen.map((call) => call.url).sort(), ["http://127.0.0.1:1/api/bots?messages=0", "http://127.0.0.1:1/api/routines/wake"]);
  assert.ok(seen.every((call) => call.init.headers["X-Chibi-Desktop-Owner"] === "token" && call.init.redirect === "error"));
});

test("a running turn, a busy conversation, a busy room or a routine run each count as work", async () => {
  const wake = { hold: false };
  assert.equal(await check({ "/api/bots": { bots: [{ busy: true }] }, "/api/routines/wake": wake })(), true);
  assert.equal(await check({ "/api/bots": { bots: [{ tasks: [{ busy: true }] }] }, "/api/routines/wake": wake })(), true);
  assert.equal(await check({ "/api/bots": { bots: [], groups: [{ busyBotId: "a" }] }, "/api/routines/wake": wake })(), true);
  assert.equal(await check({ "/api/bots": idleBots, "/api/routines/wake": { hold: true, reason: "running" } })(), true);
  assert.equal(harnessWorkInProgress(idleBots, { hold: true, reason: "due", at: 1 }), false);
});

test("an unreachable server postpones while its process is running, and not once it is down", async () => {
  const unreachable = { "/api/bots": new Error("ECONNREFUSED"), "/api/routines/wake": new Error("ECONNREFUSED") };
  assert.equal(await check(unreachable)(), true);
  assert.equal(await check(unreachable, { running: false })(), false);
});

test("an error status or an unexpected answer postpones", async () => {
  assert.equal(await check({ "/api/routines/wake": { hold: false } })(), true);
  assert.equal(await check({ "/api/bots": { error: "nope" }, "/api/routines/wake": { hold: false } })(), true);
  assert.equal(await check({ "/api/bots": idleBots, "/api/routines/wake": {} })(), true);
});
