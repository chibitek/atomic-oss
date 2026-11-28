import { readDictationSettings, saveDictationSettings } from "./dictation-store.mjs";
// Atomic Dictation, main-process side: system-wide dictation in any app
// (docs/chibitek/dictation.md). The Swift helper (native/AtomicDictation,
// bundled as Atomic Dictation.app) owns the shortcut, the microphone, speech
// recognition and typing; this module owns its settings, launches it through
// LaunchServices (so macOS attributes Microphone, Accessibility and Input
// Monitoring to the helper's own signed identity, the speech.mjs lesson),
// and answers it over a private Unix socket:
//
//   run/dictation.sock    in Atomic's own data folder, folder 0700
//   run/dictation.token   a fresh random token each launch, 0600
//
// Every message both ways carries the token. The helper never reaches the
// server itself: auto-correct requests come here and go to the server's
// /api/dictation/cleanup with the desktop owner capability, where HIPAA mode
// and the subscription opt-in are enforced. Transcripts are never written to
// disk or logged; only which apps were used is remembered (for Settings).
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { arch as osArch, release as osRelease, tmpdir } from "node:os";
import path from "node:path";

import {
  PRIVACY_PANES,
  applySettingsPatch,
  cleanHudStrings,
  helperConfig,
  knownConflicts,
  rememberApp,
  supportReason,
} from "./dictation-settings.mjs";

export const DICTATION_BUNDLE_NAME = "Atomic Dictation.app";
const SOCKET_PATH_MAX = 100;
const MAX_LINE = 1_000_000;
const CLEANUP_TIMEOUT_MS = 10_000;

/** The bundle: Resources in a packaged app, dist-native/arm64 in development. */
export function dictationBundlePath({ isPackaged, resourcesPath, appPath }) {
  return isPackaged
    ? path.join(resourcesPath, DICTATION_BUNDLE_NAME)
    : path.join(appPath, "dist-native", "arm64", DICTATION_BUNDLE_NAME);
}

/** The private run folder; a shorter one when the data path is too long for a socket. */
export function runPaths(userData) {
  let dir = path.join(userData, "run");
  if (path.join(dir, "dictation.sock").length > SOCKET_PATH_MAX) dir = path.join(tmpdir(), "atomic-run");
  return { dir, socket: path.join(dir, "dictation.sock"), token: path.join(dir, "dictation.token") };
}

function sameToken(sent, token) {
  if (typeof sent !== "string") return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * @param {{
 *   userData: string, bundlePath: string, openExternal: (url: string) => Promise<unknown>,
 *   serverRequest: (method: string, route: string, body?: unknown, signal?: AbortSignal) => Promise<{ ok: boolean, status: number, body: any }>,
 *   log?: (line: string) => void, onState?: (state: object) => void,
 *   platform?: string, darwinRelease?: string, arch?: string, launch?: (bundle: string, args: string[]) => void,
 * }} deps
 */
export function createDictation(deps) {
  const log = deps.log ?? (() => {});
  const platform = deps.platform ?? process.platform;
  const settingsFile = path.join(deps.userData, "dictation.json");
  const paths = runPaths(deps.userData);
  let settings = readSettings();
  let strings = {};
  let hipaa = { enabled: false, source: null, locked: false };
  let token = null;
  let server = null;
  let socket = null;
  let status = null;
  let helperVersion = null;
  let lastError = null;
  let launchedAt = 0;
  let stopping = false;

  function readSettings() {
    return readDictationSettings(settingsFile, "darwin");
  }

  function saveSettings() {
    saveDictationSettings(settingsFile, settings);
  }

  const support = () => supportReason({
    platform,
    darwinRelease: deps.darwinRelease ?? osRelease(),
    arch: deps.arch ?? osArch(),
    helperPresent: existsSync(deps.bundlePath),
  });

  function state() {
    return {
      platform: "darwin",
      support: support(),
      settings,
      // Apps whose own menu shortcut the system-wide chord takes over.
      conflicts: knownConflicts(settings.shortcut),
      connected: Boolean(socket),
      helperVersion,
      status,
      lastError,
      hipaa,
    };
  }

  const emit = () => deps.onState?.(state());

  function send(type, payload = {}) {
    if (!socket || !token) return;
    try {
      socket.write(`${JSON.stringify({ ...payload, type, token })}\n`);
    } catch {}
  }

  const pushConfig = () => send("config", { config: helperConfig(settings, { hipaa: hipaa.enabled, strings }) });

  async function refreshHipaa() {
    try {
      const response = await deps.serverRequest("GET", "/api/hipaa");
      if (response.ok && response.body && typeof response.body.enabled === "boolean") {
        const next = { enabled: response.body.enabled, source: response.body.source ?? null, locked: response.body.locked === true };
        const changed = next.enabled !== hipaa.enabled;
        hipaa = next;
        if (changed) pushConfig();
      }
    } catch {}
    return hipaa;
  }

  async function cleanup(message) {
    const id = typeof message.id === "string" ? message.id.slice(0, 64) : null;
    if (!id) return;
    const text = typeof message.text === "string" ? message.text.slice(0, 20_000) : "";
    // the one or two chunks already typed: read-only context for auto-correct
    const context = Array.isArray(message.context)
      ? message.context.filter((line) => typeof line === "string").slice(-2).map((line) => line.slice(0, 1_000))
      : [];
    const app = message.app && typeof message.app === "object" ? { bundleId: String(message.app.bundleId ?? "").slice(0, 200), name: String(message.app.name ?? "").slice(0, 80) } : {};
    let reply = { id, text: null, source: "none" };
    if (text && settings.autoCorrect) {
      try {
        const response = await deps.serverRequest("POST", "/api/dictation/cleanup",
          { text, context, app, allowSubscriptions: settings.useSubscriptions }, AbortSignal.timeout(CLEANUP_TIMEOUT_MS));
        if (response.ok && typeof response.body?.text === "string") reply = { id, text: response.body.text, source: response.body.source ?? "" };
      } catch {}
    }
    send("cleanupResult", reply);
  }

  function receive(message) {
    switch (message.type) {
      case "hello":
        helperVersion = typeof message.version === "string" ? message.version.slice(0, 40) : null;
        pushConfig();
        break;
      case "status":
        status = {
          phase: message.phase,
          permissions: message.permissions ?? {},
          engine: message.engine ?? {},
          hotkey: message.hotkey ?? {},
        };
        break;
      case "error":
        lastError = { code: typeof message.code === "string" ? message.code.slice(0, 60) : "unknown", at: Date.now() };
        log(`dictation helper error: ${lastError.code}`);
        break;
      case "take":
        lastError = null;
        if (message.app?.bundleId) {
          settings = rememberApp(settings, message.app);
          try { saveSettings(); } catch {}
        }
        break;
      case "cleanup":
        void cleanup(message);
        return;
      default:
        return;
    }
    emit();
  }

  function ensureServer() {
    if (server) return;
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
    chmodSync(paths.dir, 0o700);
    rmSync(paths.socket, { force: true });
    token = randomBytes(32).toString("base64url");
    writeFileSync(paths.token, `${token}\n`, { mode: 0o600 });
    chmodSync(paths.token, 0o600);
    server = createServer((connection) => {
      // One helper at a time: a newer connection replaces an older one.
      socket?.destroy();
      socket = connection;
      let buffer = "";
      connection.setEncoding("utf8");
      connection.on("data", (chunk) => {
        buffer += chunk;
        if (buffer.length > MAX_LINE) {
          connection.destroy();
          return;
        }
        let newline;
        while ((newline = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          let message;
          try { message = JSON.parse(line); } catch { continue; }
          if (!message || typeof message !== "object" || !sameToken(message.token, token)) continue;
          receive(message);
        }
      });
      const gone = () => {
        if (socket !== connection) return;
        socket = null;
        status = null;
        emit();
        // The helper went away while dictation is on (a crash, or macOS
        // stopped it): bring it back, at most every few seconds.
        if (settings.enabled && !stopping) setTimeout(() => { if (!socket && settings.enabled && !stopping) launch(); }, 3_000).unref?.();
      };
      connection.on("close", gone);
      connection.on("error", gone);
    });
    server.on("error", (error) => log(`dictation socket error: ${error?.message ?? error}`));
    server.listen(paths.socket, () => {
      try { chmodSync(paths.socket, 0o600); } catch {}
    });
  }

  function launch() {
    if (Date.now() - launchedAt < 3_000) return;
    launchedAt = Date.now();
    const args = ["--socket", paths.socket, "--token-file", paths.token];
    if (deps.launch) return deps.launch(deps.bundlePath, args);
    // LaunchServices, not a direct spawn: TCC must see the helper's own bundle.
    const child = spawn("/usr/bin/open", ["-g", deps.bundlePath, "--args", ...args], { stdio: "ignore" });
    child.on("error", (error) => log(`dictation helper launch failed: ${error?.message ?? error}`));
    child.unref();
  }

  function start() {
    if (support() !== "ok" || !settings.enabled) return;
    stopping = false;
    ensureServer();
    void refreshHipaa();
    if (!socket) launch();
  }

  function stopHelper() {
    stopping = true;
    setTimeout(() => { stopping = false; }, 5_000).unref?.();
    send("quit");
    socket?.end();
    socket = null;
    status = null;
  }

  return {
    state,
    start,
    async refresh() {
      await refreshHipaa();
      if (settings.enabled && !socket) start();
      return state();
    },
    /** The second argument is accepted for older renderers and ignored:
     * the system-wide and in-app shortcuts may now be the same chord. */
    async set(patch) {
      const next = applySettingsPatch(settings, patch);
      saveDictationSettings(settingsFile, next);
      settings = next;
      if (!settings.enabled) {
        stopHelper();
      } else {
        start();
        pushConfig();
      }
      emit();
      return state();
    },
    setStrings(raw) {
      strings = cleanHudStrings(raw);
      pushConfig();
    },
    requestPermission(kind) {
      if (!["microphone", "accessibility", "inputMonitoring"].includes(kind)) throw new Error("Unknown permission.");
      if (!socket) {
        start();
        throw new Error("Atomic Dictation is starting. Try again in a moment.");
      }
      send("requestPermission", { kind });
      return true;
    },
    openPrivacySettings(kind) {
      const pane = Object.hasOwn(PRIVACY_PANES, kind) ? PRIVACY_PANES[kind] : "Privacy";
      return deps.openExternal(`x-apple.systempreferences:com.apple.preference.security?${pane}`);
    },
    downloadEngine(engine) {
      if (engine !== "apple" && engine !== "parakeet") throw new Error("Unknown speech engine.");
      if (!socket) throw new Error("Turn on dictation first.");
      send("downloadEngine", { engine });
      return true;
    },
    stop() {
      stopHelper();
      server?.close();
      server = null;
      rmSync(paths.socket, { force: true });
      rmSync(paths.token, { force: true });
    },
  };
}
