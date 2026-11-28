import { readDictationSettings, saveDictationSettings } from "./dictation-store.mjs";
// Atomic Dictation on Windows, main-process side (docs/chibitek/dictation.md,
// "Windows"). The same settings file and Settings page as macOS
// (electron/dictation.mjs); a different split of the work:
//
//   this module      the global shortcut (Electron globalShortcut, which is
//                    RegisterHotKey), the take state machine, auto-correct
//                    through the server, the per-app switches, the HUD text
//   atomic-dictation.ps1 (electron/resources/windows, run with powershell.exe
//                    -STA over private stdio): Windows' own on-device speech
//                    recognizer (System.Speech), typing through the
//                    clipboard and Ctrl+V, and which program is in front
//
// Code first: the only model call is the existing, optional auto-correct
// (server/routes/dictation.ts, same rules and HIPAA lock as macOS).
// Transcripts are never written to disk or logged; only which apps were used
// is remembered (for Settings).
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { release as osRelease } from "node:os";
import path from "node:path";

import {
  WINDOWS_PRIVACY_URLS,
  applySettingsPatch,
  cleanHudStrings,
  knownConflicts,
  rememberApp,
  supportReason,
  windowsAccelerator,
} from "./dictation-settings.mjs";

export const WINDOWS_HELPER_SCRIPT = "atomic-dictation.ps1";
const CLEANUP_TIMEOUT_MS = 10_000;
const DOUBLE_PRESS_MS = 250;
const MAX_LINE = 1_000_000;
const MIN_CONFIDENCE = 0.1;
const ATOMIC_IMAGES = new Set(["atomic.exe", "electron.exe"]);

/** English HUD lines, used until the renderer sends the active language's. */
const HUD_FALLBACK = Object.freeze({
  listening: "Listening. Press the shortcut again to stop, Esc to cancel.",
  listeningHipaa: "Listening. HIPAA mode: nothing leaves this PC.",
  transcribing: "Finishing.",
  correcting: "Correcting.",
  cancelled: "Cancelled.",
  nothingHeard: "Nothing heard.",
  busy: "Still typing the last one.",
  micDenied: "Atomic can't use the microphone. Check Windows Settings > Privacy > Microphone.",
  secureField: "That is a password field. Nothing was typed.",
  appDisabled: "Dictation is off in this app.",
  engineUnsupported: "Windows speech recognition is not installed for any language on this PC.",
  engineFailed: "Windows speech recognition stopped. Try again.",
  pasteFailed: "Couldn't type here. The words are on the clipboard.",
  pausedOtherApp: "Paused while another app is in front. Switch back to keep typing.",
  pausedHeldText: "You switched apps, so the words are on the clipboard.",
});

/** The helper script: Resources in a packaged app, the source tree in development. */
export function windowsHelperPath({ isPackaged, resourcesPath, appPath }) {
  return isPackaged
    ? path.join(resourcesPath, "atomic-dictation", WINDOWS_HELPER_SCRIPT)
    : path.join(appPath, "electron", "resources", "windows", WINDOWS_HELPER_SCRIPT);
}

/** powershell.exe arguments for the helper. -STA: the clipboard needs a
 * single-threaded apartment. Bypass applies to this one process only. */
export function windowsHelperArgs(scriptPath, { check = false } = {}) {
  return ["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", scriptPath, ...(check ? ["-Check"] : [])];
}

/** Joins one recognized phrase onto what this take already typed: System.Speech
 * returns phrases without a leading space, so every phrase after the first
 * gets one. Nothing typed is ever rewritten. */
export function joinChunk(text, { first }) {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return first ? clean : ` ${clean}`;
}

/** Whether the shortcut should be let go while `app` is in front: the person
 * switched dictation off there (Settings > Dictation, per-app switches). */
export function passThroughFor(settings, app) {
  const id = app?.bundleId;
  return typeof id === "string" && settings.disabledApps.includes(id);
}

/**
 * @param {{
 *   userData: string, scriptPath: string,
 *   globalShortcut: { register(accelerator: string, callback: () => void): boolean, unregister(accelerator: string): void },
 *   serverRequest: (method: string, route: string, body?: unknown, signal?: AbortSignal) => Promise<{ ok: boolean, status: number, body: any }>,
 *   openExternal: (url: string) => Promise<unknown>,
 *   writeClipboard?: (text: string) => void,
 *   hud?: { show(text: string): void, hide(): void },
 *   spawnHelper?: (scriptPath: string) => import("node:child_process").ChildProcess,
 *   log?: (line: string) => void, onState?: (state: object) => void,
 *   windowsRelease?: string, now?: () => number,
 * }} deps
 */
export function createWindowsDictation(deps) {
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => Date.now());
  const settingsFile = path.join(deps.userData, "dictation.json");
  let settings = readSettings();
  let strings = {};
  let hipaa = { enabled: false, source: null, locked: false };
  let child = null;
  let buffer = "";
  let helperVersion = null;
  let recognizers = null;
  let phase = "idle";
  let lastError = null;
  let microphone = "not-determined";
  let registered = null; // the accelerator currently held
  let hotkeyError = null;
  let escapeHeld = false;
  let foreground = null;
  let take = null; // { app, typed: string[], first: boolean, queue: Promise, held: string[] }
  let lastPress = 0;
  let stopping = false;
  let insertSeq = 0;
  const pendingInserts = new Map();

  function readSettings() {
    return readDictationSettings(settingsFile, "win32");
  }

  function saveSettings() {
    saveDictationSettings(settingsFile, settings);
  }

  const support = () => supportReason({
    platform: "win32",
    windowsRelease: deps.windowsRelease ?? osRelease(),
    helperPresent: existsSync(deps.scriptPath),
  });

  const hudLine = (id) => strings[id] ?? HUD_FALLBACK[id] ?? "";
  const showHud = (id) => { try { deps.hud?.show(hudLine(id)); } catch {} };
  const hideHud = () => { try { deps.hud?.hide(); } catch {} };

  function state() {
    const engineMissing = Array.isArray(recognizers) && recognizers.length === 0;
    return {
      platform: "win32",
      support: support(),
      settings,
      conflicts: knownConflicts(settings.shortcut, "win32"),
      connected: Boolean(child),
      helperVersion,
      status: child ? {
        phase,
        // Windows has no Accessibility or Input Monitoring switch; only the
        // microphone can be blocked (Windows Settings > Privacy > Microphone).
        permissions: { microphone },
        engine: {
          windows: { supported: !engineMissing, installed: !engineMissing, languages: (recognizers ?? []).map((r) => r.culture) },
          active: engineMissing ? undefined : "windows",
          unsupported: engineMissing || undefined,
        },
        hotkey: { registered: Boolean(registered), error: hotkeyError ?? undefined, passThrough: passThroughFor(settings, foreground) && phase !== "recording" },
      } : null,
      lastError,
      hipaa,
    };
  }

  const emit = () => deps.onState?.(state());

  function send(type, payload = {}) {
    if (!child?.stdin?.writable) return;
    try { child.stdin.write(`${JSON.stringify({ ...payload, type })}\n`); } catch {}
  }

  function setError(code) {
    lastError = { code, at: now() };
    log(`dictation helper error: ${code}`);
  }

  // ── the shortcut ───────────────────────────────────────────────────
  function releaseHotkey() {
    if (!registered) return;
    try { deps.globalShortcut.unregister(registered); } catch {}
    registered = null;
  }

  /** Hold the chord unless dictation is off, the person let it through in the
   * app in front, or a take is running (then it is the stop key and stays). */
  function syncHotkey() {
    const want = settings.enabled && child && support() === "ok"
      && (phase !== "idle" || !passThroughFor(settings, foreground))
      ? windowsAccelerator(settings.shortcut) : null;
    if (want === registered) return;
    releaseHotkey();
    hotkeyError = null;
    if (!want) return;
    let ok = false;
    try { ok = deps.globalShortcut.register(want, onPress); } catch { ok = false; }
    if (ok) registered = want;
    // RegisterHotKey fails when another program already holds the chord.
    else hotkeyError = "taken";
  }

  function holdEscape(on) {
    if (on === escapeHeld) return;
    if (on) {
      try { escapeHeld = deps.globalShortcut.register("Escape", () => cancelTake()); } catch { escapeHeld = false; }
    } else {
      try { deps.globalShortcut.unregister("Escape"); } catch {}
      escapeHeld = false;
    }
  }

  function onPress() {
    const at = now();
    if (at - lastPress < DOUBLE_PRESS_MS) return; // a doubled key event, not a second press
    lastPress = at;
    if (phase === "idle") beginTake();
    else if (phase === "recording") endTake();
    else showHud("busy");
  }

  // ── a take ─────────────────────────────────────────────────────────
  function beginTake() {
    if (passThroughFor(settings, foreground)) {
      showHud("appDisabled");
      return;
    }
    take = { app: foreground, typed: [], first: true, queue: Promise.resolve(), held: [] };
    phase = "recording";
    send("start", { culture: null, vocabulary: settings.vocabulary });
    holdEscape(true);
    showHud(hipaa.enabled ? "listeningHipaa" : "listening");
    emit();
  }

  function endTake() {
    phase = "finishing";
    holdEscape(false);
    send("stop");
    showHud("transcribing");
    emit();
  }

  function cancelTake() {
    if (phase !== "recording") return;
    phase = "finishing";
    holdEscape(false);
    if (take) take.cancelled = true;
    send("cancel");
    showHud("cancelled");
    emit();
  }

  async function correct(text, current) {
    if (!settings.autoCorrect) return text;
    try {
      const response = await deps.serverRequest("POST", "/api/dictation/cleanup", {
        text,
        context: current.typed.slice(-2),
        app: current.app ? { bundleId: current.app.bundleId, name: current.app.name } : {},
        allowSubscriptions: settings.useSubscriptions,
      }, AbortSignal.timeout(CLEANUP_TIMEOUT_MS));
      if (response.ok && typeof response.body?.text === "string" && response.body.text.trim()) return response.body.text.trim();
    } catch {}
    return text;
  }

  function insert(text) {
    const id = `i${++insertSeq}`;
    return new Promise((resolve) => {
      pendingInserts.set(id, resolve);
      send("insert", { id, text });
      setTimeout(() => {
        if (pendingInserts.delete(id)) resolve({ ok: false, code: "paste-failed" });
      }, 5_000).unref?.();
    });
  }

  const inTargetApp = (current) => !current.app || !foreground || foreground.bundleId === current.app.bundleId;

  /** One recognized phrase: auto-correct, then type it in order. While
   * another app is in front it is held, never typed somewhere else. */
  function onFinal(message) {
    const current = take;
    if (!current || current.cancelled) return;
    const raw = typeof message.text === "string" ? message.text.slice(0, 20_000) : "";
    if (!raw.trim() || (typeof message.confidence === "number" && message.confidence < MIN_CONFIDENCE)) return;
    current.queue = current.queue.then(async () => {
      if (current.cancelled) return;
      const corrected = await correct(raw, current);
      const piece = joinChunk(corrected, { first: current.first });
      if (!piece) return;
      current.first = false;
      if (!inTargetApp(current)) {
        current.held.push(piece);
        showHud("pausedOtherApp");
        return;
      }
      const result = await insert(piece);
      if (result.ok) {
        current.typed.push(piece.trim());
      } else if (result.code === "secure-field") {
        setError("secure-field");
        showHud("secureField");
      } else {
        deps.writeClipboard?.(piece.trim());
        setError("paste-failed");
        showHud("pasteFailed");
      }
      emit();
    });
  }

  async function flushHeld(current) {
    if (!current.held.length) return;
    const text = current.held.join("");
    current.held = [];
    const result = await insert(text);
    if (result.ok) current.typed.push(text.trim());
    else {
      deps.writeClipboard?.(text.trim());
      setError(result.code === "secure-field" ? "secure-field" : "paste-failed");
    }
  }

  function onEnded(message) {
    const current = take;
    phase = "idle";
    holdEscape(false);
    if (message.code) setError(message.code);
    if (!current) { hideHud(); syncHotkey(); emit(); return; }
    current.queue.then(async () => {
      if (current.held.length) {
        if (inTargetApp(current)) await flushHeld(current);
        else {
          deps.writeClipboard?.(current.held.join("").trim());
          current.held = [];
          setError("held-on-clipboard");
          showHud("pausedHeldText");
        }
      }
      if (!current.cancelled && current.typed.length === 0 && !lastError) showHud("nothingHeard");
      if (current.app?.bundleId && current.typed.length && !ATOMIC_IMAGES.has(current.app.bundleId)) {
        settings = rememberApp(settings, current.app);
        try { saveSettings(); } catch {}
        lastError = null;
      }
      if (take === current) take = null;
      setTimeout(hideHud, 1_200).unref?.();
      syncHotkey();
      emit();
    });
  }

  function receive(message) {
    switch (message.type) {
      case "hello":
        helperVersion = typeof message.version === "string" ? message.version.slice(0, 40) : null;
        recognizers = Array.isArray(message.recognizers)
          ? message.recognizers.filter((r) => r && typeof r.culture === "string").slice(0, 40).map((r) => ({ culture: r.culture.slice(0, 20), name: String(r.name ?? "").slice(0, 120) }))
          : [];
        syncHotkey();
        break;
      case "status":
        if (message.phase === "recording") microphone = "granted";
        break;
      case "partial":
        return; // no live bubble on Windows yet; partials are never typed
      case "final":
        onFinal(message);
        return;
      case "ended":
        onEnded(message);
        return;
      case "inserted":
      case "insertFailed": {
        const resolve = pendingInserts.get(message.id);
        if (resolve) {
          pendingInserts.delete(message.id);
          resolve(message.type === "inserted" ? { ok: true } : { ok: false, code: message.code });
        }
        return;
      }
      case "foreground": {
        const app = message.app && typeof message.app.bundleId === "string"
          ? { bundleId: message.app.bundleId.slice(0, 200).toLowerCase(), name: String(message.app.name ?? message.app.bundleId).slice(0, 80) }
          : null;
        foreground = app;
        if (take && phase !== "idle" && take.held.length && inTargetApp(take)) {
          const current = take;
          current.queue = current.queue.then(() => flushHeld(current));
        }
        syncHotkey();
        break;
      }
      case "error": {
        const code = typeof message.code === "string" ? message.code.slice(0, 60) : "unknown";
        if (code === "microphone-failed") microphone = "denied";
        if (code === "engine-missing") recognizers = [];
        setError(code);
        if (phase === "recording") {
          phase = "idle";
          holdEscape(false);
          take = null;
          showHud(code === "microphone-failed" ? "micDenied" : code === "engine-missing" ? "engineUnsupported" : "engineFailed");
          setTimeout(hideHud, 2_500).unref?.();
          syncHotkey();
        }
        break;
      }
      default:
        return;
    }
    emit();
  }

  function onData(chunk) {
    buffer += chunk;
    if (buffer.length > MAX_LINE) { buffer = ""; return; }
    let newline;
    while ((newline = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, newline).trim();
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith("{")) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message && typeof message === "object") receive(message);
    }
  }

  function launch() {
    if (child) return;
    const spawnHelper = deps.spawnHelper ?? ((script) => spawn("powershell.exe", windowsHelperArgs(script), { stdio: ["pipe", "pipe", "ignore"], windowsHide: true }));
    let proc;
    try { proc = spawnHelper(deps.scriptPath); } catch (error) { log(`dictation helper launch failed: ${error?.message ?? error}`); return; }
    child = proc;
    buffer = "";
    proc.stdout?.setEncoding?.("utf8");
    proc.stdout?.on("data", onData);
    const gone = () => {
      if (child !== proc) return;
      child = null;
      phase = "idle";
      take = null;
      holdEscape(false);
      releaseHotkey();
      for (const resolve of pendingInserts.values()) resolve({ ok: false, code: "paste-failed" });
      pendingInserts.clear();
      emit();
      if (settings.enabled && !stopping) setTimeout(() => { if (!child && settings.enabled && !stopping) start(); }, 3_000).unref?.();
    };
    proc.on("exit", gone);
    proc.on("error", (error) => { log(`dictation helper failed: ${error?.message ?? error}`); gone(); });
  }

  async function refreshHipaa() {
    try {
      const response = await deps.serverRequest("GET", "/api/hipaa");
      if (response.ok && response.body && typeof response.body.enabled === "boolean") {
        hipaa = { enabled: response.body.enabled, source: response.body.source ?? null, locked: response.body.locked === true };
      }
    } catch {}
    return hipaa;
  }

  function start() {
    if (support() !== "ok" || !settings.enabled) return;
    stopping = false;
    void refreshHipaa();
    launch();
    syncHotkey();
  }

  function stopHelper() {
    stopping = true;
    holdEscape(false);
    releaseHotkey();
    send("quit");
    const proc = child;
    child = null;
    phase = "idle";
    take = null;
    setTimeout(() => { try { proc?.kill(); } catch {} }, 2_000).unref?.();
    hideHud();
  }

  return {
    state,
    start,
    async refresh() {
      await refreshHipaa();
      if (settings.enabled && !child) start();
      return state();
    },
    async set(patch) {
      const next = applySettingsPatch(settings, patch, "win32");
      saveDictationSettings(settingsFile, next);
      settings = next;
      if (!settings.enabled) stopHelper();
      else { start(); syncHotkey(); }
      emit();
      return state();
    },
    setStrings(raw) {
      strings = cleanHudStrings(raw);
    },
    requestPermission(kind) {
      if (kind !== "microphone") throw new Error("Windows only asks about the microphone.");
      void deps.openExternal(WINDOWS_PRIVACY_URLS.microphone);
      return true;
    },
    openPrivacySettings(kind) {
      return deps.openExternal(kind === "speech" ? WINDOWS_PRIVACY_URLS.speech : WINDOWS_PRIVACY_URLS.microphone);
    },
    downloadEngine() {
      // Windows speech languages are added in Windows Settings > Time & language > Speech.
      void deps.openExternal("ms-settings:speech");
      return true;
    },
    stop() {
      stopHelper();
    },
    // for tests
    _press: () => onPress(),
  };
}
