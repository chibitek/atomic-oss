import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { activateExistingWindow, nodeScriptLaunchArgs, releaseSingleInstanceLock, reviveRenderer, runNodeScript, surfaceForSecondInstance, trackRendererHealth } from "./single-instance.mjs";

function fakeWindow({ destroyed = false, minimized = false, focused = false } = {}) {
  const calls = [];
  return {
    calls,
    isDestroyed: () => destroyed,
    isMinimized: () => minimized,
    isFocused: () => focused,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };
}

test("shows and focuses the only living window", () => {
  const win = fakeWindow();
  assert.equal(activateExistingWindow([win]), true);
  assert.deepEqual(win.calls, ["show", "focus"]);
});

test("restores a minimized window before showing it", () => {
  const win = fakeWindow({ minimized: true });
  assert.equal(activateExistingWindow([win]), true);
  assert.deepEqual(win.calls, ["restore", "show", "focus"]);
});

test("skips destroyed windows without touching them", () => {
  const dead = fakeWindow({ destroyed: true });
  const alive = fakeWindow();
  assert.equal(activateExistingWindow([dead, alive]), true);
  assert.deepEqual(dead.calls, []);
  assert.deepEqual(alive.calls, ["show", "focus"]);
});

test("prefers the focused window among several", () => {
  const first = fakeWindow();
  const second = fakeWindow({ focused: true });
  assert.equal(activateExistingWindow([first, second]), true);
  assert.deepEqual(first.calls, []);
  assert.deepEqual(second.calls, ["show", "focus"]);
});

test("reports failure when no window can be activated", () => {
  const dead = fakeWindow({ destroyed: true });
  assert.equal(activateExistingWindow([]), false);
  assert.equal(activateExistingWindow([dead]), false);
  assert.deepEqual(dead.calls, []);
});

function fakeApp({ holdsLock = true } = {}) {
  const calls = [];
  let held = holdsLock;
  return {
    calls,
    hasSingleInstanceLock: () => held,
    releaseSingleInstanceLock: () => {
      held = false;
      calls.push("releaseSingleInstanceLock");
    },
  };
}

test("releases a held single-instance lock for an update relaunch", () => {
  const app = fakeApp();
  assert.equal(releaseSingleInstanceLock(app), true);
  assert.deepEqual(app.calls, ["releaseSingleInstanceLock"]);
});

test("stays a no-op when the lock is not held", () => {
  const app = fakeApp({ holdsLock: false });
  assert.equal(releaseSingleInstanceLock(app), false);
  assert.deepEqual(app.calls, []);
});

test("releases the lock only once when the update signal fires twice", () => {
  const app = fakeApp();
  assert.equal(releaseSingleInstanceLock(app), true);
  assert.equal(releaseSingleInstanceLock(app), false);
  assert.deepEqual(app.calls, ["releaseSingleInstanceLock"]);
});

test("a second launch opens a window when the running app has none", () => {
  let created = 0;
  const result = surfaceForSecondInstance({ windows: [], ready: true, shuttingDown: false, createWindow: () => created++ });
  assert.equal(result, "created");
  assert.equal(created, 1);
});

test("a second launch surfaces an existing window instead of opening another", () => {
  const win = fakeWindow();
  let created = 0;
  assert.equal(surfaceForSecondInstance({ windows: [win], ready: true, shuttingDown: false, createWindow: () => created++ }), "activated");
  assert.equal(created, 0);
  assert.deepEqual(win.calls, ["show", "focus"]);
});

test("a second launch never opens a window during startup or shutdown", () => {
  let created = 0;
  const createWindow = () => created++;
  assert.equal(surfaceForSecondInstance({ windows: [], ready: false, shuttingDown: false, createWindow }), "none");
  assert.equal(surfaceForSecondInstance({ windows: [fakeWindow({ destroyed: true })], ready: true, shuttingDown: true, createWindow }), "none");
  assert.equal(created, 0);
});

const files = new Set(["C:\\tools\\gemini\\index.js", "cli.mjs", "C:\\data\\clear.cjs"]);
const isFile = (file) => files.has(file);

test("a script launch on Atomic's executable runs as Node", () => {
  assert.deepEqual(nodeScriptLaunchArgs(["C:\\tools\\gemini\\index.js", "--version"], isFile), ["C:\\tools\\gemini\\index.js", "--version"]);
  assert.deepEqual(nodeScriptLaunchArgs(["--max-old-space-size=8192", "cli.mjs"], isFile), ["--max-old-space-size=8192", "cli.mjs"]);
  assert.deepEqual(nodeScriptLaunchArgs(["--require", "C:\\data\\clear.cjs", "cli.mjs"], isFile), ["--require", "C:\\data\\clear.cjs", "cli.mjs"]);
  assert.deepEqual(nodeScriptLaunchArgs(["-e", "process.exit(0)"], isFile), ["-e", "process.exit(0)"]);
});

test("a person or installer opening Atomic stays a normal launch", () => {
  assert.equal(nodeScriptLaunchArgs([], isFile), null);
  assert.equal(nodeScriptLaunchArgs(["chibi://join/abc"], isFile), null);
  assert.equal(nodeScriptLaunchArgs(["--updated", "--force-run"], isFile), null);
  assert.equal(nodeScriptLaunchArgs(["missing.js"], isFile), null);
  assert.equal(nodeScriptLaunchArgs(["C:\\Users\\me\\notes.txt"], isFile), null);
});

test("a Node-script launch spawns without blocking and keeps the run-as-Node environment", async () => {
  let spawned;
  const run = runNodeScript("/fake/atomic", ["-e", "process.exit(0)"], (execPath, args, options) => {
    spawned = { execPath, args, options };
    const child = new EventEmitter();
    queueMicrotask(() => child.emit("exit", 7));
    return child;
  });
  assert.equal(spawned.execPath, "/fake/atomic");
  assert.deepEqual(spawned.args, ["-e", "process.exit(0)"]);
  assert.equal(spawned.options.stdio, "inherit");
  assert.equal(spawned.options.windowsHide, true);
  assert.equal(spawned.options.env.ELECTRON_RUN_AS_NODE, "1");
  assert.equal(await run, 7);
});

test("a Node-script launch surfaces the real exit status, and failures exit 1", async () => {
  assert.equal(await runNodeScript(process.execPath, ["-e", "process.exit(5)"]), 5);
  const errored = new EventEmitter();
  const run = runNodeScript("/fake/atomic", ["cli.mjs"], () => errored);
  queueMicrotask(() => errored.emit("error", new Error("ENOENT")));
  assert.equal(await run, 1);
  const signalled = new EventEmitter();
  const killed = runNodeScript("/fake/atomic", ["cli.mjs"], () => signalled);
  queueMicrotask(() => signalled.emit("exit", null, "SIGTERM"));
  assert.equal(await killed, 1);
});

function fakeContents({ crashed = false } = {}) {
  const handlers = {};
  return {
    calls: [],
    on: (event, handler) => { handlers[event] = handler; },
    emit: (event) => handlers[event]?.(),
    isCrashed: () => crashed,
    forcefullyCrashRenderer() { this.calls.push("forcefullyCrashRenderer"); },
    reload() { this.calls.push("reload"); },
  };
}

test("a relaunch kills and reloads a hung renderer before surfacing the window", () => {
  const win = { ...fakeWindow(), webContents: fakeContents() };
  trackRendererHealth(win);
  win.webContents.emit("unresponsive");
  assert.equal(activateExistingWindow([win]), true);
  assert.deepEqual(win.webContents.calls, ["forcefullyCrashRenderer", "reload"]);
  assert.deepEqual(win.calls, ["show", "focus"]);
  // Revived once: the next surfacing leaves a healthy renderer alone.
  assert.equal(reviveRenderer(win), false);
});

test("a renderer that recovered on its own is not killed", () => {
  const win = { ...fakeWindow(), webContents: fakeContents() };
  trackRendererHealth(win);
  win.webContents.emit("unresponsive");
  win.webContents.emit("responsive");
  assert.equal(reviveRenderer(win), false);
  assert.deepEqual(win.webContents.calls, []);
});

test("a crashed renderer is reloaded, a healthy one untouched", () => {
  const crashed = { ...fakeWindow(), webContents: fakeContents({ crashed: true }) };
  assert.equal(reviveRenderer(crashed), true);
  assert.deepEqual(crashed.webContents.calls, ["reload"]);
  assert.equal(reviveRenderer({ ...fakeWindow(), webContents: fakeContents() }), false);
  assert.equal(reviveRenderer(fakeWindow()), false);
});
