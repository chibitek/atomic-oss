// Single-instance policy for the desktop shell, kept Electron-free so the
// activation rules stay unit-testable with plain object fakes.

import { spawn } from "node:child_process";

// Surface the existing app when a second launch gets absorbed: restore a
// minimized window, then show and focus. Prefer whatever window currently
// holds focus so a future multi-window layout lands predictably; otherwise
// the first living window wins.
export function activateExistingWindow(windows) {
  const alive = windows.filter((win) => win && !win.isDestroyed());
  if (alive.length === 0) return false;
  const target = alive.findLast((win) => win.isFocused()) ?? alive[0];
  reviveRenderer(target);
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  return true;
}

// Engines on Windows run as `Atomic.exe <script>` with ELECTRON_RUN_AS_NODE.
// A tool that starts Atomic's executable through a shell or a sync spawn
// (which the engine-side spawn patch in server/node-runtime.ts cannot reach)
// drops that variable, and the launch becomes a second Atomic: it restores
// and focuses the person's minimized window, then exits without running the
// script. Recognize such a launch so it can run as Node instead. Returns the
// arguments for Node, or null for a normal app launch (no args, a deep link,
// installer or Chromium switches).
const NODE_EVAL_FLAGS = new Set(["-e", "--eval", "-p", "--print"]);
const NODE_VALUE_FLAGS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--input-type", "--conditions", "-C"]);
const SCRIPT_EXTENSION = /\.(?:c|m)?js$/i;

export function nodeScriptLaunchArgs(args, isFile) {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (NODE_EVAL_FLAGS.has(arg)) return args;
    if (NODE_VALUE_FLAGS.has(arg)) { i++; continue; }
    if (arg.startsWith("-")) continue;
    return SCRIPT_EXTENSION.test(arg) && isFile(arg) ? args : null;
  }
  return null;
}

// Run a recognized Node-script launch as Node, inheriting this process's
// stdio, and resolve with the exit status to pass to process.exit. Spawned
// asynchronously so the Electron main process never blocks its event loop;
// the caller awaits this at top level, which stops the rest of startup from
// running until the script finishes, exactly as the old sync spawn did.
export function runNodeScript(execPath, args, spawnImpl = spawn) {
  const child = spawnImpl(execPath, args, {
    stdio: "inherit",
    windowsHide: true,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
  });
  return new Promise((resolve) => {
    child.on("error", () => resolve(1));
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

// Drop this process's single-instance lock. The update-relaunch path needs
// it: Squirrel.Mac can start the new build while the old process is still
// inside its deferred before-quit cleanup, and the new copy exits at the
// lock check unless the old one lets go first. The guard keeps the release
// idempotent because both Electron and electron-updater can emit
// before-quit-for-update for the same install.
export function releaseSingleInstanceLock(app) {
  if (!app.hasSingleInstanceLock()) return false;
  app.releaseSingleInstanceLock();
  return true;
}

// A second launch must always leave the person looking at Atomic. On macOS
// closing the last window keeps this process (and the single-instance lock)
// alive with no window at all, so a relaunch from Finder, Launchpad or a
// freshly copied /Applications bundle loses the lock, exits silently, and
// finds nothing here to surface: to the person the app bounced in the Dock
// and quit. Open a new window instead, once startup has settled the server
// (before that, the startup screen is the window and startup opens the main
// one itself).
export function surfaceForSecondInstance({ windows, ready, shuttingDown, createWindow }) {
  if (activateExistingWindow(windows)) return "activated";
  if (!ready || shuttingDown) return "none";
  createWindow();
  return "created";
}

// A window whose renderer hung or died looks like "Atomic does not open":
// the lock holder absorbs every relaunch, and show()/focus() on a dead page
// changes nothing on screen, so the person is left force-quitting the
// Renderer helper by hand. Remember which windows Chromium reported hung and
// bring the page back (kill the stuck renderer, then reload) before surfacing.
const hungRenderers = new WeakSet();

export function trackRendererHealth(win) {
  win.webContents.on("unresponsive", () => hungRenderers.add(win));
  win.webContents.on("responsive", () => hungRenderers.delete(win));
  return win;
}

export function reviveRenderer(win) {
  const contents = win.webContents;
  if (!contents) return false;
  if (hungRenderers.has(win)) {
    hungRenderers.delete(win);
    contents.forcefullyCrashRenderer();
    contents.reload();
    return true;
  }
  if (contents.isCrashed()) {
    contents.reload();
    return true;
  }
  return false;
}
