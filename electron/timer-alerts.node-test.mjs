import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createTimerAlerts, HOLD_AWAKE_MS } from "./timer-alerts.mjs";

const NOW = 1_800_000_000_000;
function setup(platform = "darwin") {
  const log = { notes: [], played: [], beeps: 0, dismissed: [], shown: 0, held: 0, killed: 0 };
  class Notification extends EventEmitter {
    constructor(options) { super(); this.options = options; this.closed = false; log.notes.push(this); }
    show() {}
    close() { this.closed = true; }
  }
  const alerts = createTimerAlerts({
    Notification, platform, now: () => NOW,
    powerSaveBlocker: { start: () => { log.held++; return 7; }, stop: id => { assert.equal(id, 7); log.held--; } },
    spawn: (command, args) => { log.played.push([command, ...args]); return Object.assign(new EventEmitter(), { kill: () => { log.killed++; } }); },
    beep: () => { log.beeps++; }, dismiss: id => log.dismissed.push(id), showWindow: () => { log.shown++; },
  });
  const send = (...timers) => alerts.receive({ type: "openmausbot:timers", timers });
  return { alerts, log, send };
}
const timer = (over = {}) => ({ id: "a", kind: "timer", label: "", durationMs: 60_000, endsAt: NOW, ringingSince: null, ...over });

test("rings once per timer, and stops when the server says so", () => {
  const { log, send } = setup();
  assert.equal(send(timer({ endsAt: NOW + 60_000 })), true);
  assert.equal(log.notes.length, 0);
  send(timer({ ringingSince: NOW }));
  send(timer({ ringingSince: NOW }));
  assert.equal(log.notes.length, 1);
  assert.deepEqual(log.played, [["/usr/bin/afplay", "/System/Library/Sounds/Glass.aiff"]]);
  send();
  assert.equal(log.notes[0].closed, true);
  assert.equal(log.killed, 1);
});

test("Stop and a click both stop it; a click also opens Atomic", () => {
  const { log, send, alerts } = setup();
  send(timer({ ringingSince: NOW }));
  log.notes[0].emit("action");
  assert.deepEqual([log.dismissed, log.shown], [["a"], 0]);
  log.notes[0].emit("click");
  assert.deepEqual([log.dismissed, log.shown], [["a", "a"], 1]);
  alerts.clear();
});

test("says when it is late", () => {
  const { log, send, alerts } = setup();
  send(timer({ endsAt: NOW - 3_600_000, ringingSince: NOW }));
  assert.match(log.notes[0].options.body, /while this computer was off or asleep/);
  alerts.clear();
});

test("keeps the computer awake only when something is due soon", () => {
  const { log, send } = setup();
  send(timer({ kind: "alarm", endsAt: NOW + HOLD_AWAKE_MS + 1 }));
  assert.equal(log.held, 0);
  send(timer({ endsAt: NOW + 60_000 }));
  send(timer({ endsAt: NOW + 60_000 }));
  assert.equal(log.held, 1);
  send();
  assert.equal(log.held, 0);
});

test("beeps where there is no Mac sound, and ignores other messages", () => {
  const { log, send, alerts } = setup("win32");
  assert.equal(alerts.receive({ type: "something-else" }), false);
  send(timer({ ringingSince: NOW }));
  assert.deepEqual([log.beeps, log.played.length], [1, 0]);
  alerts.clear();
});
