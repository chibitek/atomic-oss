// CUA computer-use wiring for the Electron main process.
//
// Two modes, per cua-driver's EMBEDDING.md:
//  - "embedded" (packaged app): spawn our own private daemon via
//    EmbeddedCuaDriverHost so TCC grants attribute to OpenMausBot and the
//    driver inherits them. One prompt, named OpenMausBot, out of the box.
//  - "standalone" (dev): attach to an already-installed CuaDriver.app daemon
//    (its own TCC identity, typically already granted on a dev machine).
//
// Agents never talk to the daemon socket directly — they spawn the official
// stdio MCP proxy: `cua-driver mcp [--embedded --socket <path>]`. The proxy
// executes nothing; the host-owned daemon does.
//
// The resulting connection descriptor is written to
// <userData>/cua-connection.json for the harness server to hand to drivers.

import { app, ipcMain } from "electron";
import { execFile, spawn } from "node:child_process";
import { createRequire } from "node:module";
import { promisify } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { pathToFileURL } from "node:url";
import localOriginModule from "./local-origin.cjs";
import { registerAtomicLiveIpc, stopAtomicLive } from "./atomic-live.mjs";

// Local control answers only the local server's UI (electron/local-origin.cjs).
const { localOnly } = localOriginModule;

const require = createRequire(import.meta.url);
const { createCuaConnectionStore } = require("./cua-connection.cjs");
const {
  createExistingProfileAuthStore,
  isExistingProfileAuthorized,
  standaloneOpenArgs,
  startEmbeddedWithExistingProfileGrant,
} = require("./cua-existing-profile.cjs");
const {
  createLinuxCuaPreferenceStore,
  createLinuxCuaRuntime,
  createUnavailableLinuxRuntime,
} = require("./cua-linux-runtime.cjs");
const {
  cleanupAppImageCuaBundle,
  reapStaleAppImageCuaBundles,
  stageAppImageCuaBundle,
} = require("./cua-linux-bundle.cjs");
const { linuxLocalControlSupport } = require("./capabilities.cjs");

const INSTALLED_DRIVER = "/Applications/CuaDriver.app/Contents/MacOS/cua-driver";
const STANDALONE_SOCKET = path.join(
  app.getPath("home"),
  "Library/Caches/cua-driver/cua-driver.sock",
);
const HOST_BUNDLE_ID = "com.chibitek.atomic";
const PERMISSION_WATCH_MS = 2_500;
const PERMISSION_WATCH_LIMIT_MS = 15 * 60_000;
const CUA_ENV = { CUA_DRIVER_RS_TELEMETRY_ENABLED: "0" };
const execFileAsync = promisify(execFile);
process.env.CUA_DRIVER_RS_TELEMETRY_ENABLED ??= "0";

// Where cua-driver installs itself on Windows: under the user profile, with
// the packages directory holding the versioned releases. The installer's own
// directory is kept as a fallback for machines where the layout differs.
const WIN_INSTALLED_DRIVERS = [
  path.join(app.getPath("home"), ".cua-driver", "packages", "current", "cua-driver.exe"),
  path.join(app.getPath("home"), "AppData", "Local", "Programs", "CuaDriver", "cua-driver.exe"),
];
let embeddedHost = null; // EmbeddedCuaDriverHost | null
let startupAbort = null;
let lifecycleGeneration = 0;
let macRetry = null;
let permissionWatch = null;
let linuxRuntime = null;
let linuxBundleStage = null;
let stateListener = () => {};
const connectionStore = createCuaConnectionStore({
  getUserData: () => app.getPath("userData"),
});
const existingProfileAuthStore = createExistingProfileAuthStore({
  getUserData: () => app.getPath("userData"),
});

function existingProfileAuthorized() {
  return isExistingProfileAuthorized({ store: existingProfileAuthStore });
}

function ensureLinuxRuntime() {
  if (!linuxRuntime) {
    const support = linuxLocalControlSupport(process.platform, process.env);
    if (!support.available) {
      linuxRuntime = createUnavailableLinuxRuntime({
        connectionStore,
        preferenceStore: createLinuxCuaPreferenceStore({
          getUserData: () => app.getPath("userData"),
        }),
        clearPreference: true,
        reasonCode: support.reasonCode,
        message: support.message,
        onChange: (connection) => stateListener(connection),
      });
      return linuxRuntime;
    }
    try {
      let bundledDriverPath;
      if (app.isPackaged && !process.env.CUA_DRIVER_PATH) {
        bundledDriverPath = path.join(process.resourcesPath, "cua-linux-x64", "cua-driver");
        // AppImage builders may normalize the read-only resource tree to 0755
        // or 0775. Always copy only the pinned binaries to a fresh 0700
        // process-owned directory and verify their hashes after the copy, so
        // every AppImage follows the same execution invariant.
        if (process.env.APPIMAGE) {
          reapStaleAppImageCuaBundles();
          linuxBundleStage ??= stageAppImageCuaBundle({ resourcesPath: process.resourcesPath });
          bundledDriverPath = linuxBundleStage.driverPath;
        }
      }
      linuxRuntime = createLinuxCuaRuntime({
        getUserData: () => app.getPath("userData"),
        connectionStore,
        bundledDriverPath,
        onChange: (connection) => stateListener(connection),
      });
    } catch (error) {
      console.error("[cua] Bundled Linux driver failed integrity validation:", error);
      linuxRuntime = createUnavailableLinuxRuntime({
        connectionStore,
        onChange: (connection) => stateListener(connection),
      });
    }
  }
  return linuxRuntime;
}

export function setCuaStateListener(listener) {
  stateListener = typeof listener === "function" ? listener : () => {};
}

function persistAndNotify(next) {
  const connection = connectionStore.persist(next);
  stateListener(connection);
  return connection;
}

export function resolveWindowsDriver() {
  for (const candidate of WIN_INSTALLED_DRIVERS) {
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

export function resolveDriverBinary() {
  if (process.env.CUA_DRIVER_PATH) return process.env.CUA_DRIVER_PATH;
  if (app.isPackaged) {
    const bundled = path.join(process.resourcesPath, "cua-driver" + (process.platform === "win32" ? ".exe" : ""));
    if (fs.existsSync(bundled)) return bundled;
  }
  if (process.platform === "darwin" && fs.existsSync(INSTALLED_DRIVER)) return INSTALLED_DRIVER;
  if (process.platform === "win32") {
    const staged = path.join(app.getAppPath(), "dist-native", "cua-win32-x64", "cua-driver.exe");
    return fs.existsSync(staged) ? staged : resolveWindowsDriver();
  }
  return null;
}

export function resolveEmbeddedDriverBinary(binary) {
  if (process.platform !== "win32" || !app.isPackaged || process.env.CUA_DRIVER_PATH ||
      binary !== path.join(process.resourcesPath, "cua-driver.exe")) return binary;
  const background = path.join(process.resourcesPath, "cua-driver-background.exe");
  if (!fs.existsSync(background)) throw new Error("Packaged background CUA driver is missing; reinstall Atomic");
  return background;
}

function socketAlive(sockPath) {
  return new Promise((resolve) => {
    if (!fs.existsSync(sockPath)) return resolve(false);
    const s = net.createConnection(sockPath);
    let timer;
    const done = (ok) => {
      clearTimeout(timer);
      s.destroy();
      resolve(ok);
    };
    s.once("connect", () => done(true));
    s.once("error", () => done(false));
    timer = setTimeout(() => done(false), 1500);
    timer.unref();
  });
}

async function loadEmbeddedSdk() {
  if (!app.isPackaged) {
    if (process.platform === "win32") return import("@trycua/cua-driver/embedded");
    const [embedded, permissions] = await Promise.all([
      import("@trycua/cua-driver/embedded"),
      import("@trycua/cua-driver/electron"),
    ]);
    return { ...embedded, ...permissions };
  }
  const isWindows = process.platform === "win32";
  process.env.OPENMAUSBOT_CUA_SDK_LIBRARY = path.join(
    process.resourcesPath,
    "cua-sdk",
    "native",
    isWindows ? "cua_driver_sdk.dll" : "libcua_driver_sdk.dylib",
  );
  return import(pathToFileURL(path.join(process.resourcesPath, "cua-sdk", "cua-sdk.mjs")).href);
}

async function runAbortableExec(command, args, options, signal) {
  const proc = execFileAsync(command, args, options);
  // execFile's AbortSignal path can send TERM independently of its timeout
  // killSignal. Stop must also bound a launcher that ignores TERM.
  const abort = () => proc.child?.kill("SIGKILL");
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try { return await proc; }
  finally { signal.removeEventListener("abort", abort); }
}

async function attachStandalone(signal, { grantExistingProfile = false, forceRestart = false } = {}) {
  // Windows must stay on the owned embedded host, never an unrelated daemon.
  if (process.platform !== "darwin") return null;
  const driver = fs.existsSync(INSTALLED_DRIVER) ? INSTALLED_DRIVER : null;
  if (!driver) return null;
  if (forceRestart && (await socketAlive(STANDALONE_SOCKET))) {
    signal.throwIfAborted();
    try {
      await runAbortableExec(driver, ["stop", "--socket", STANDALONE_SOCKET], {
        timeout: 5_000, killSignal: "SIGKILL", maxBuffer: 8_192,
        env: { ...process.env, ...CUA_ENV },
      }, signal);
    } catch {
      signal.throwIfAborted();
    }
    for (let i = 0; i < 15; i++) {
      signal.throwIfAborted();
      if (!(await socketAlive(STANDALONE_SOCKET))) break;
      await delay(100, undefined, { signal });
    }
  }
  if (!(await socketAlive(STANDALONE_SOCKET))) {
    signal.throwIfAborted();
    // Launch CuaDriver.app through LaunchServices so Accessibility /
    // Screen Recording stay on com.trycua.driver — the identity this
    // machine already granted — instead of the freshly signed OpenMausBot.
    await runAbortableExec(
      "/usr/bin/open",
      standaloneOpenArgs({ existingProfileAuthorized: grantExistingProfile }),
      { timeout: 8_000, killSignal: "SIGKILL", maxBuffer: 8_192 },
      signal,
    );
    for (let i = 0; i < 25; i++) {
      signal.throwIfAborted();
      if (await socketAlive(STANDALONE_SOCKET)) break;
      await delay(200, undefined, { signal });
    }
  }
  if (!(await socketAlive(STANDALONE_SOCKET))) return null;
  return {
    mode: "standalone",
    socketPath: STANDALONE_SOCKET,
    mcpCommand: driver,
    mcpArgs: ["mcp"],
    mcpEnv: { ...CUA_ENV },
    existingProfileAuthorized: grantExistingProfile,
  };
}

/** Read-only macOS probe (never shows a prompt): are Accessibility and Screen Recording granted? */
async function macPermissionsGranted() {
  try {
    const { systemPreferences } = await import("electron");
    return systemPreferences.isTrustedAccessibilityClient(false) &&
      systemPreferences.getMediaAccessStatus("screen") === "granted";
  } catch {
    return false;
  }
}

function stopPermissionWatch() {
  if (permissionWatch) clearInterval(permissionWatch);
  permissionWatch = null;
}

/** Computer Use used to stay "unavailable" after the person switched Accessibility / Screen Recording on
 * in System Settings until they found Retry or restarted the app, which felt like granting it again every
 * time. Watch (silently) and start the driver as soon as both are granted. */
function watchMacPermissions() {
  if (process.platform !== "darwin" || permissionWatch) return;
  const generation = lifecycleGeneration;
  const startedAt = Date.now();
  permissionWatch = setInterval(async () => {
    if (generation !== lifecycleGeneration || Date.now() - startedAt > PERMISSION_WATCH_LIMIT_MS) return stopPermissionWatch();
    if (!(await macPermissionsGranted())) return;
    stopPermissionWatch();
    try {
      await stopCua();
      await startCua();
    } catch (error) {
      console.error("[cua] automatic restart after permissions were granted failed:", error);
    }
  }, PERMISSION_WATCH_MS);
  permissionWatch.unref?.();
}

async function startEmbedded(binary, signal, { grantExistingProfile = false } = {}) {
  // Import from the staged Resources tree in production. The app intentionally
  // excludes general node_modules, so a bare package import only works in dev.
  const sdk = await loadEmbeddedSdk();
  signal.throwIfAborted();
  // CUA's embedding contract requires grants before the child daemon starts;
  // these SDK calls execute in Electron main so macOS attributes them to
  // OpenMausBot rather than to a terminal or helper process.
  if (process.platform === "darwin") {
    const permissionStatus = sdk.requestMacOSPermissions();
    if (!sdk.hasRequiredMacOSPermissions(permissionStatus)) {
      const missing = [
        !permissionStatus.accessibility && "Accessibility",
        !permissionStatus.screenRecording && "Screen Recording",
      ].filter(Boolean).join(" and ");
      watchMacPermissions();
      throw new Error(`${missing || "macOS permissions"} required; grant access in System Settings and Atomic starts Computer Use on its own once both are on`);
    }
    if (grantExistingProfile) {
      const started = await startEmbeddedWithExistingProfileGrant({
        binary, driverBinary: resolveEmbeddedDriverBinary(binary),
        hostBundleId: HOST_BUNDLE_ID, cuaEnv: CUA_ENV, signal, socketAlive, spawnProcess: spawn, fileSystem: fs,
      });
      embeddedHost = started.host;
      return started.connection;
    }
  }
  // The native SDK owns the child lifecycle but exposes no windowsHide option.
  const host = new sdk.EmbeddedCuaDriverHost(resolveEmbeddedDriverBinary(binary), HOST_BUNDLE_ID);
  try {
    const conn = await host.start({ signal });
    signal.throwIfAborted();
    embeddedHost = host;
    return {
      mode: "embedded",
      socketPath: conn.socketPath,
      mcpCommand: binary,
      mcpArgs: ["mcp", "--embedded", "--socket", conn.socketPath],
      mcpEnv: { ...CUA_ENV, CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_HOST_BUNDLE_ID: HOST_BUNDLE_ID },
      existingProfileAuthorized: false,
    };
  } catch (err) {
    try {
      await host.stop();
    } catch {
      // startup already failed; stop is best-effort before destroy
    }
    host.uniffiDestroy?.();
    throw err;
  }
}

export async function startCua({ restartStandalone = false } = {}) {
  if (process.platform === "linux") return ensureLinuxRuntime().initialize();
  lifecycleGeneration++;
  startupAbort?.abort();
  startupAbort = new AbortController();
  const { signal } = startupAbort;
  const binary = resolveDriverBinary();
  if (!binary) {
    return persistAndNotify({
      mode: "unavailable",
      reason: "cua-driver binary not found",
    });
  }

  const grantExistingProfile = existingProfileAuthorized();
  const wantEmbedded =
    process.platform === "win32" || app.isPackaged || process.env.OPENMAUSBOT_CUA_EMBEDDED === "1";
  let nextConnection;

  if (wantEmbedded) {
    try {
      nextConnection = await startEmbedded(binary, signal, { grantExistingProfile });
    } catch (err) {
      signal.throwIfAborted();
      try {
        nextConnection = await attachStandalone(signal, {
          grantExistingProfile,
          forceRestart: restartStandalone,
        });
      } catch (standaloneError) {
        signal.throwIfAborted();
        nextConnection = {
          mode: "unavailable",
          reason: `embedded host failed: ${err?.message ?? err}; standalone launch failed: ${standaloneError?.message ?? standaloneError}`,
        };
      }
      if (!nextConnection) {
        nextConnection = {
          mode: "unavailable",
          reason: `embedded host failed: ${err?.message ?? err}`,
        };
      }
    }
  } else if (process.platform === "darwin" && (await socketAlive(STANDALONE_SOCKET))) {
    // Dev machine with the platform CuaDriver daemon already running. Windows
    // is deliberately excluded: there the shared pipe belongs to whatever
    // driver the user happens to have, so it is never adopted implicitly.
    if (restartStandalone) {
      try {
        nextConnection = await attachStandalone(signal, { grantExistingProfile, forceRestart: true });
      } catch (standaloneError) {
        signal.throwIfAborted();
        nextConnection = { mode: "unavailable", reason: `standalone restart failed: ${standaloneError?.message ?? standaloneError}` };
      }
      nextConnection ??= { mode: "unavailable", reason: "standalone cua-driver did not restart cleanly" };
    } else {
      nextConnection = {
        mode: "standalone",
        socketPath: STANDALONE_SOCKET,
        mcpCommand: binary,
        mcpArgs: ["mcp"],
        mcpEnv: { ...CUA_ENV },
        existingProfileAuthorized: grantExistingProfile,
      };
    }
  } else {
    nextConnection = {
      mode: "unavailable",
      reason:
        "no running cua-driver daemon; run `cua-driver serve` or grant via `cua-driver permissions grant`",
    };
  }

  signal.throwIfAborted();
  return persistAndNotify(nextConnection);
}

export async function cuaPermissionsStatus() {
  const binary = resolveDriverBinary();
  if (!binary) return { available: false };
  const out = await execFileAsync(binary, ["permissions", "status", "--json"], {
    encoding: "utf8",
    timeout: 5000,
    killSignal: "SIGKILL",
    maxBuffer: 65_536,
    windowsHide: true,
    env: { ...process.env, ...CUA_ENV },
  }).catch((error) => ({ stdout: error.stdout }));
  try {
    return { available: true, ...JSON.parse(out.stdout) };
  } catch {
    return { available: true, raw: out.stdout?.trim() };
  }
}

export async function stopCua() {
  stopPermissionWatch();
  stopAtomicLive();
  lifecycleGeneration++;
  startupAbort?.abort();
  startupAbort = null;
  if (linuxRuntime) {
    await linuxRuntime.shutdown();
    if (linuxBundleStage) {
      cleanupAppImageCuaBundle(linuxBundleStage);
      linuxBundleStage = null;
    }
    return;
  }
  const host = embeddedHost;
  embeddedHost = null;
  if (host) {
    try {
      await host.stop();
      host.uniffiDestroy?.();
    } catch {
      // daemon holds a parent-liveness pipe; host death closes it anyway
    }
  }
  if (!startupAbort && connectionStore.get()) {
    persistAndNotify({ mode: "unavailable", reason: "desktop-host-stopped" });
  }
}

export function registerCuaIpc() {
  registerAtomicLiveIpc(); // Atomic Live drives This computer through Cua Driver (docs/atomic-live.md)
  ipcMain.handle("cua:connection", localOnly("cua:connection", () => connectionStore.get()));
  ipcMain.handle("cua:permissions", localOnly("cua:permissions", () => cuaPermissionsStatus()));
  ipcMain.handle("cua:linux-status", localOnly("cua:linux-status", () =>
    process.platform === "linux"
      ? ensureLinuxRuntime().getStatus()
      : { enabled: false, status: "unavailable", reasonCode: "unsupported-platform" },
  ));
  ipcMain.handle("cua:linux-enable", localOnly("cua:linux-enable", async () => {
    if (process.platform !== "linux") {
      return { enabled: false, status: "unavailable", reasonCode: "unsupported-platform" };
    }
    try {
      await ensureLinuxRuntime().enable();
    } catch (error) {
      console.error("[cua] Linux enable failed:", error);
    }
    return ensureLinuxRuntime().getStatus();
  }));
  ipcMain.handle("cua:linux-disable", localOnly("cua:linux-disable", async () => {
    if (process.platform !== "linux") {
      return { enabled: false, status: "unavailable", reasonCode: "unsupported-platform" };
    }
    try {
      await ensureLinuxRuntime().disable();
    } catch (error) {
      console.error("[cua] Linux disable failed:", error);
    }
    return ensureLinuxRuntime().getStatus();
  }));
  const restartDesktopCua = ({ restartStandalone = false } = {}) => {
    // Concurrent IPC requests share the whole stop/start sequence. A later
    // explicit Stop (including quit) or startup cancels its delayed restart.
    const platformLabel = process.platform === "darwin" ? "macOS" : "Windows";
    macRetry ??= (async () => {
      try {
        const stopping = stopCua();
        const generation = lifecycleGeneration;
        await stopping;
        if (generation !== lifecycleGeneration) throw new Error("Computer use restart cancelled");
        const connection = await startCua({ restartStandalone });
        const ready = connection?.mode === "embedded" || connection?.mode === "standalone";
        return {
          enabled: ready,
          status: ready ? "ready" : "error",
          reasonCode: ready ? undefined : "permissions-required",
          message: connection?.reason,
        };
      } catch (error) {
        console.error(`[cua] ${platformLabel} retry failed:`, error);
        return {
          enabled: false,
          status: "error",
          reasonCode: "permissions-required",
          message: error instanceof Error ? error.message : String(error),
        };
      }
    })().finally(() => { macRetry = null; });
    return macRetry;
  };

  ipcMain.handle("cua:existing-profile-auth-status", localOnly("cua:existing-profile-auth-status", () => ({
    authorized: existingProfileAuthorized(),
    active: connectionStore.get()?.existingProfileAuthorized === true,
  })));
  ipcMain.handle("cua:set-existing-profile-auth", localOnly("cua:set-existing-profile-auth", async (_event, authorized) => {
    if (typeof authorized !== "boolean") throw new Error("authorized must be a boolean");
    existingProfileAuthStore.setAuthorized(authorized);
    if (process.platform !== "darwin" && process.platform !== "win32") {
      return { authorized, ready: false, status: "unavailable", existingProfileAuthorized: false, message: "Existing-profile authorization is only supported on macOS and Windows." };
    }
    const result = await restartDesktopCua({ restartStandalone: true });
    return { authorized, ready: result.enabled, status: result.status, existingProfileAuthorized: connectionStore.get()?.existingProfileAuthorized === true, message: result.message };
  }));
  ipcMain.handle("cua:linux-retry", localOnly("cua:linux-retry", async () => {
    if (process.platform === "darwin" || process.platform === "win32") {
      return restartDesktopCua();
    }
    if (process.platform !== "linux") {
      return { enabled: false, status: "unavailable", reasonCode: "unsupported-platform" };
    }
    try {
      await ensureLinuxRuntime().retry();
    } catch (error) {
      console.error("[cua] Linux retry failed:", error);
    }
    return ensureLinuxRuntime().getStatus();
  }));
}
