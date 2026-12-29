// Atomic Live's main-process side (docs/atomic-live.md): the HUD pill, the
// click-through pointing overlay, the Esc kill switch, the input guard and the
// change-gated screen sampler. Electron is injected so
// electron/atomic-live-controller.test.mjs runs it with fakes.
// The pill-plus-pointer layout follows an idea from Opensky
// (github.com/saadkamal/opensky, MIT License; see NOTICE). Original code.
//
// IPC, all wrapped with localOnly() by the caller except the HUD's own channel:
//   atomic-live:show {botName}   the local renderer turned Atomic Live on (it becomes
//                            the event target)
//   atomic-live:hide             Atomic Live is off
//   atomic-live:status {state, label, detail}   what the HUD shows
//   atomic-live:point {x, y, label}             where the overlay points (pixels)
//   atomic-live:bot-acted        the bot's own input is coming; not the person
//   atomic-live:screen           primary display size in pixels for scroll targets
//   atomic-live:mic {mic, heard} what the HUD's hands-free mic shows
//                            (src/lib/atomic-live-voice.ts)
//   atomic-live-hud:action {type, text?}  from the HUD window only
//   atomic-live-hud:resize {width, height}  from the HUD window only: fit its content
// Events to the renderer on "atomic-live:event":
//   {type: "pause", reason} {type: "resume"} {type: "stop"}
//   {type: "utterance", text} {type: "human"} {type: "screen-changed"}
//   {type: "mic", action: "mute" | "unmute" | "retry"}
// Privacy: text typed into the HUD or heard by the mic goes between the
// renderer and the HUD only, and is never logged or stored here.
import { createChangeGate, lumaGrid } from "./atomic-live-frames.mjs";
import { createInputGuard, createKillSwitch, KILL_WINDOW_MS } from "./atomic-live-guard.mjs";
import { classifyProtectedWindows } from "./atomic-live-privacy.mjs";

export const GUARD_POLL_MS = 200;
export const FRAME_POLL_MS = 600;
export const THUMB_SIZE = { width: 64, height: 40 };
export const MAX_HUD_TEXT = 4000;
export const MAX_HEARD_TEXT = 200;
// The compact emblem-and-pill HUD; it grows to fit its controls when they open
// (atomic-live-hud.js asks through "atomic-live-hud:resize").
const HUD_SIZE = { width: 180, height: 176 };
export const HUD_MIN_SIZE = { width: 120, height: 120 };
export const HUD_MAX_SIZE = { width: 520, height: 420 };
const STATES = new Set(["active", "paused", "off", "working"]);
const HUD_ACTIONS = new Set(["pause", "resume", "stop", "utterance", "mute", "unmute", "mic-retry", "barge-in"]);
const MIC_ACTIONS = { mute: "mute", unmute: "unmute", "mic-retry": "retry" };
const MIC_STATES = new Set(["off", "listening", "hearing", "muted", "paused", "denied", "unavailable"]);
const HUD_STRINGS = [
  "pause", "resume", "stop", "placeholder", "send", "mute", "unmute", "retry",
  "listening", "muted", "micPaused", "micDenied", "micUnavailable", "incognitoShield", "duplex", "localVoice", "bargeIn", "speaking",
  "statusListening", "statusHearing", "statusThinking", "statusPaused", "statusMuted", "statusMicOff",
];

/** @param {unknown} value */
function cleanText(value, max = 200) {
  return typeof value === "string" ? value.slice(0, max) : "";
}

/**
 * @param {{
 *   BrowserWindow: any, globalShortcut: any, screen: any, powerMonitor: any,
 *   desktopCapturer: any, ipcMain: any,
 *   localOnly: (channel: string, handler: Function) => Function,
 *   preloadPath: string, hudPath: string, overlayPath: string,
 *   now?: () => number,
 *   timers?: { setInterval: typeof setInterval, clearInterval: typeof clearInterval, setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} deps
 */
export function createAtomicLiveController(deps) {
  const now = deps.now ?? Date.now;
  const timers = deps.timers ?? { setInterval, clearInterval, setTimeout, clearTimeout };
  const guard = createInputGuard({ now });
  const kill = createKillSwitch({ now });
  const gate = createChangeGate();
  /** @type {any} */ let target = null;
  /** @type {any} */ let hud = null;
  /** @type {any} */ let overlay = null;
  let state = "off";
  /** @type {any} */ let guardTimer = null;
  /** @type {any} */ let frameTimer = null;
  /** @type {any} */ let escTimer = null;
  let escRegistered = false;
  let sampling = false;
  let shieldKind = null;
  let incognitoShield = true;
  const allowCapture = deps.allowCapture ?? process.env.ATOMIC_LIVE_ALLOW_CAPTURE === "1";
  /** @type {Record<string, string>} */ let strings = {};

  function emit(event) {
    if (target && !target.isDestroyed?.()) target.send("atomic-live:event", event);
  }

  function windowOptions(extra) {
    return {
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      hasShadow: false,
      show: false,
      alwaysOnTop: true,
      backgroundColor: "#00000000",
      webPreferences: { preload: deps.preloadPath, contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
      ...extra,
    };
  }

  function openWindows() {
    const display = deps.screen.getPrimaryDisplay();
    const area = display.workArea;
    if (!overlay || overlay.isDestroyed()) {
      overlay = new deps.BrowserWindow(windowOptions({ ...display.bounds, focusable: false, movable: false }));
      overlay.setIgnoreMouseEvents(true);
      if (!allowCapture) overlay.setContentProtection?.(true);
      overlay.setAlwaysOnTop(true, "screen-saver");
      overlay.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      overlay.loadFile(deps.overlayPath);
      overlay.showInactive();
    }
    if (!hud || hud.isDestroyed()) {
      hud = new deps.BrowserWindow(windowOptions({
        ...HUD_SIZE,
        x: Math.round(area.x + (area.width - HUD_SIZE.width) / 2),
        y: area.y + 12,
        focusable: true,
      }));
      if (!allowCapture) hud.setContentProtection?.(true);
      hud.setAlwaysOnTop(true, "screen-saver");
      hud.setVisibleOnAllWorkspaces?.(true, { visibleOnFullScreen: true });
      hud.loadFile(deps.hudPath);
      hud.showInactive();
    }
  }

  function closeWindows() {
    for (const win of [hud, overlay]) if (win && !win.isDestroyed()) win.destroy();
    hud = null;
    overlay = null;
  }

  function registerEsc() {
    if (escRegistered) return;
    escRegistered = Boolean(deps.globalShortcut.register("Escape", onEscape));
  }

  function unregisterEsc() {
    if (escTimer) timers.clearTimeout(escTimer);
    escTimer = null;
    if (escRegistered) deps.globalShortcut.unregister("Escape");
    escRegistered = false;
  }

  function onEscape() {
    if (kill.press() === "stop") {
      emit({ type: "stop" });
      return;
    }
    emit({ type: "pause", reason: "escape" });
    // Esc belongs to Atomic Live only while the bot may act, plus the window for
    // the second press; a paused session gives Esc back to every app.
    if (escTimer) timers.clearTimeout(escTimer);
    escTimer = timers.setTimeout(() => {
      escTimer = null;
      if (state !== "active" && state !== "working") unregisterEsc();
    }, KILL_WINDOW_MS + 50);
  }

  function overHud(cursor) {
    if (!hud || hud.isDestroyed()) return false;
    if (hud.isFocused?.()) return true;
    const box = hud.getBounds?.();
    return Boolean(box && cursor && cursor.x >= box.x && cursor.x < box.x + box.width && cursor.y >= box.y && cursor.y < box.y + box.height);
  }

  // The guard watches only while the session waits on the person's next word
  // ("active"). During the bot's own planned turn ("working") its clicks move
  // the cursor, so the yield is Esc or the HUD's Pause instead.
  function sampleGuard() {
    if (state !== "active") return;
    let cursor = null;
    let idleSeconds = null;
    try {
      cursor = deps.screen.getCursorScreenPoint();
    } catch {}
    try {
      idleSeconds = deps.powerMonitor.getSystemIdleTime();
    } catch {}
    // Using the HUD itself (typing a request, pressing Pause) is not taking over.
    if (guard.sample({ cursor, idleSeconds }) && !overHud(cursor)) emit({ type: "human" });
  }

  async function checkWindowPrivacy() {
    try {
      const titles = deps.getWindowTitles
        ? await deps.getWindowTitles()
        : (await deps.desktopCapturer.getSources({ types: ["window"], thumbnailSize: { width: 0, height: 0 } }))
            .map((source) => (typeof source?.name === "string" ? source.name : ""))
            .filter(Boolean);
      const hit = classifyProtectedWindows(titles, { incognitoShield });
      if (hit) {
        if (shieldKind !== hit.kind) {
          shieldKind = hit.kind;
          emit({ type: "shield", blocked: true, kind: hit.kind, reason: hit.reason });
        }
        return true;
      }
      if (shieldKind !== null) {
        shieldKind = null;
        emit({ type: "shield", blocked: false });
      }
    } catch {
      // Window enumeration unavailable: proceed with screen sampling.
    }
    return false;
  }

  async function sampleFrame() {
    if (sampling || (state !== "active" && state !== "working" && shieldKind === null)) return;
    sampling = true;
    try {
      if (await checkWindowPrivacy()) return;
      if (state !== "active" && state !== "working") return;
      const sources = await deps.desktopCapturer.getSources({ types: ["screen"], thumbnailSize: THUMB_SIZE });
      const thumb = sources?.[0]?.thumbnail;
      if (!thumb || thumb.isEmpty?.()) return;
      const size = thumb.getSize();
      const grid = lumaGrid(thumb.toBitmap(), size.width, size.height);
      if (gate.push(grid)) emit({ type: "screen-changed" });
    } catch {
      // No screen permission or no display: the session still works, it just
      // waits a fixed time after each step instead of for a change.
    } finally {
      sampling = false;
    }
  }

  function startMonitors() {
    if (!guardTimer) guardTimer = timers.setInterval(sampleGuard, GUARD_POLL_MS);
    if (!frameTimer) frameTimer = timers.setInterval(() => void sampleFrame(), FRAME_POLL_MS);
  }

  function stopMonitors() {
    if (guardTimer) timers.clearInterval(guardTimer);
    if (frameTimer) timers.clearInterval(frameTimer);
    guardTimer = null;
    frameTimer = null;
  }

  function setState(next) {
    state = next;
    if (state === "active" || state === "working") {
      guard.reset();
      registerEsc();
      startMonitors();
    } else if (state === "paused" && shieldKind !== null) {
      if (!kill.armed()) unregisterEsc();
      if (guardTimer) { timers.clearInterval(guardTimer); guardTimer = null; }
      if (!frameTimer) frameTimer = timers.setInterval(() => void sampleFrame(), FRAME_POLL_MS);
    } else {
      if (!kill.armed()) unregisterEsc();
      stopMonitors();
    }
  }

  const api = {
    show(sender, payload) {
      target = sender;
      strings = {};
      if (payload?.strings && typeof payload.strings === "object") {
        for (const key of HUD_STRINGS) {
          const value = cleanText(payload.strings[key], 80);
          if (value) strings[key] = value;
        }
      }
      openWindows();
      gate.reset();
      setState("active");
      api.status({ state: "active", label: cleanText(payload?.botName, 80), detail: "" });
      return api.screenSize();
    },
    hide() {
      shieldKind = null;
      setState("off");
      unregisterEsc();
      closeWindows();
      target = null;
    },
    status(payload) {
      const next = STATES.has(payload?.state) ? payload.state : state;
      const shield = payload?.shield === "incognito" ? payload.shield : null;
      if (typeof payload?.incognitoShield === "boolean") incognitoShield = payload.incognitoShield;
      if (next !== state) setState(next);
      const voiceMode = payload?.voiceMode === "duplex" || payload?.voiceMode === "local" ? payload.voiceMode : "off";
      const speaking = Boolean(payload?.speaking);
      const receipts = Array.isArray(payload?.receipts)
        ? payload.receipts.slice(-3).map((r) => ({
            label: cleanText(r?.label, 120),
            durationMs: typeof r?.durationMs === "number" && Number.isFinite(r.durationMs) ? Math.max(0, Math.round(r.durationMs)) : null,
            outcome: r?.outcome === "refused" || r?.outcome === "shielded" || r?.outcome === "uncertain" ? r.outcome : "ok",
          }))
        : [];
      const status = { state: next, label: cleanText(payload?.label, 80), detail: cleanText(payload?.detail, 240), shield, voiceMode, speaking, receipts, strings };
      if (hud && !hud.isDestroyed()) hud.webContents.send("atomic-live-hud:status", status);
    },
    /** The hands-free mic's state and the words heard so far, for the HUD only. */
    mic(payload) {
      if (!MIC_STATES.has(payload?.mic)) return false;
      const view = { mic: payload.mic, heard: cleanText(payload?.heard, MAX_HEARD_TEXT) };
      if (hud && !hud.isDestroyed()) hud.webContents.send("atomic-live-hud:mic", view);
      return true;
    },
    point(payload) {
      const x = Number(payload?.x);
      const y = Number(payload?.y);
      if (!overlay || overlay.isDestroyed() || !Number.isFinite(x) || !Number.isFinite(y)) return;
      // The point is in driver pixels; the overlay window is in points.
      const scale = deps.screen.getPrimaryDisplay().scaleFactor || 1;
      overlay.webContents.send("atomic-live-overlay:point", { x: x / scale, y: y / scale, label: cleanText(payload?.label, 80) });
    },
    botActed() {
      guard.noteBotAction();
    },
    /** Primary display in true pixels: Cua Driver's desktop target takes
     * pixels and converts to points itself (server/remote-desktop.ts). */
    screenSize() {
      const display = deps.screen.getPrimaryDisplay();
      const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
      return { width: Math.round(display.size.width * scale), height: Math.round(display.size.height * scale) };
    },
    /** From the HUD window only. */
    hudAction(sender, payload) {
      if (!hud || hud.isDestroyed() || sender !== hud.webContents) return false;
      const type = payload?.type;
      if (!HUD_ACTIONS.has(type)) return false;
      if (type === "utterance") {
        const text = typeof payload.text === "string" ? payload.text.trim().slice(0, MAX_HUD_TEXT) : "";
        if (!text) return false;
        emit({ type: "utterance", text });
      } else if (type === "pause") emit({ type: "pause", reason: "hud" });
      else if (type in MIC_ACTIONS) emit({ type: "mic", action: MIC_ACTIONS[type] });
      else emit({ type });
      return true;
    },
    /** From the HUD window only: fit the window to the HUD, keeping its top
     * centre (where the person dragged it) and staying on the work area. */
    hudResize(sender, payload) {
      if (!hud || hud.isDestroyed() || sender !== hud.webContents) return false;
      const width = Math.round(Number(payload?.width));
      const height = Math.round(Number(payload?.height));
      if (!Number.isFinite(width) || !Number.isFinite(height)) return false;
      const box = hud.getBounds();
      const size = {
        width: Math.min(HUD_MAX_SIZE.width, Math.max(HUD_MIN_SIZE.width, width)),
        height: Math.min(HUD_MAX_SIZE.height, Math.max(HUD_MIN_SIZE.height, height)),
      };
      if (size.width === box.width && size.height === box.height) return true;
      const area = deps.screen.getPrimaryDisplay().workArea;
      let x = Math.round(box.x + (box.width - size.width) / 2);
      const y = Math.min(Math.max(box.y, area.y), area.y + area.height - size.height);
      x = Math.min(Math.max(x, area.x), area.x + area.width - size.width);
      hud.setBounds({ x, y, ...size });
      return true;
    },
    state: () => state,
    escRegistered: () => escRegistered,
    windows: () => ({ hud, overlay }),
    /** Test hooks: run one guard or frame sample now. */
    sampleGuard,
    sampleFrame,
    onEscape,
  };

  function register() {
    const local = deps.localOnly;
    deps.ipcMain.handle("atomic-live:show", local("atomic-live:show", (event, payload) => api.show(event.sender, payload)));
    deps.ipcMain.handle("atomic-live:hide", local("atomic-live:hide", () => api.hide()));
    deps.ipcMain.handle("atomic-live:status", local("atomic-live:status", (_event, payload) => api.status(payload)));
    deps.ipcMain.handle("atomic-live:point", local("atomic-live:point", (_event, payload) => api.point(payload)));
    deps.ipcMain.handle("atomic-live:bot-acted", local("atomic-live:bot-acted", () => api.botActed()));
    deps.ipcMain.handle("atomic-live:screen", local("atomic-live:screen", () => api.screenSize()));
    deps.ipcMain.handle("atomic-live:mic", local("atomic-live:mic", (_event, payload) => api.mic(payload)));
    // The HUD is a local file, not the app's origin: it is checked by sender.
    deps.ipcMain.handle("atomic-live-hud:action", (event, payload) => api.hudAction(event.sender, payload));
    deps.ipcMain.handle("atomic-live-hud:resize", (event, payload) => api.hudResize(event.sender, payload));
  }

  return Object.assign(api, { register });
}
