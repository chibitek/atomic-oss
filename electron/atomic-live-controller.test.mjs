// Atomic Live's main-process controller with Electron faked: IPC registration and
// origin checks, the HUD and overlay windows, the Esc kill switch, the input
// guard and the change-gated sampler.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { KILL_WINDOW_MS } from "./atomic-live-guard.mjs";
import { createAtomicLiveController, HUD_MAX_SIZE, HUD_MIN_SIZE } from "./atomic-live-controller.mjs";

class FakeContents {
  constructor() { this.sent = []; }
  send(channel, value) { this.sent.push([channel, value]); }
  isDestroyed() { return false; }
}

function setup(overrides = {}) {
  const windows = [];
  class FakeWindow {
    constructor(options) {
      this.options = options;
      this.webContents = new FakeContents();
      this.destroyed = false;
      this.ignoreMouse = false;
      this.focused = false;
      this.contentProtected = false;
      windows.push(this);
    }
    setIgnoreMouseEvents(value) { this.ignoreMouse = value; }
    setContentProtection(value) { this.contentProtected = value; }
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    loadFile(file) { this.file = file; }
    showInactive() { this.shown = true; }
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; }
    isFocused() { return this.focused; }
    setBounds(bounds) { this.boundsSet = bounds; Object.assign(this.options, bounds); }
    getBounds() { return { x: this.options.x ?? 0, y: this.options.y ?? 0, width: this.options.width, height: this.options.height }; }
  }
  const handlers = new Map();
  const localChannels = [];
  const shortcuts = new Map();
  let cursor = { x: 10, y: 600 };
  let idle = 30;
  let clock = 50_000;
  let thumb = 120;
  const timers = [];
  const deps = {
    BrowserWindow: FakeWindow,
    ipcMain: { handle: (channel, fn) => handlers.set(channel, fn) },
    localOnly: (channel, fn) => { localChannels.push(channel); return fn; },
    globalShortcut: {
      register: (accelerator, fn) => { shortcuts.set(accelerator, fn); return true; },
      unregister: (accelerator) => { shortcuts.delete(accelerator); },
    },
    screen: {
      getPrimaryDisplay: () => ({ bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 875 }, size: { width: 1440, height: 900 }, scaleFactor: 2 }),
      getCursorScreenPoint: () => cursor,
    },
    powerMonitor: { getSystemIdleTime: () => idle },
    desktopCapturer: {
      getSources: async () => [{ thumbnail: {
        isEmpty: () => false,
        getSize: () => ({ width: 8, height: 4 }),
        toBitmap: () => new Uint8Array(8 * 4 * 4).fill(thumb),
      } }],
    },
    preloadPath: "/app/electron/atomic-live-preload.cjs",
    hudPath: "/app/electron/atomic-live-hud.html",
    overlayPath: "/app/electron/atomic-live-overlay.html",
    now: () => clock,
    timers: {
      setInterval: (fn, ms) => { const t = { fn, ms, kind: "interval" }; timers.push(t); return t; },
      clearInterval: (t) => { t.cleared = true; },
      setTimeout: (fn, ms) => { const t = { fn, ms, kind: "timeout" }; timers.push(t); return t; },
      clearTimeout: (t) => { if (t) t.cleared = true; },
    },
  };
  const controller = createAtomicLiveController({ ...deps, ...overrides });
  controller.register();
  const renderer = new FakeContents();
  const invoke = (channel, payload, sender = renderer) => handlers.get(channel)({ sender, senderFrame: { url: "http://127.0.0.1:1" } }, payload);
  return {
    controller, windows, handlers, localChannels, shortcuts, renderer, invoke, timers,
    events: () => renderer.sent.filter(([channel]) => channel === "atomic-live:event").map(([, value]) => value),
    move: (x, y) => { cursor = { x, y }; },
    setIdle: (value) => { idle = value; },
    tick: (ms) => { clock += ms; },
    setThumb: (value) => { thumb = value; },
  };
}

describe("Atomic Live controller IPC", () => {
  it("registers every renderer channel behind localOnly, and the HUD channel by sender", () => {
    const s = setup();
    expect(s.localChannels.sort()).toEqual(["atomic-live:bot-acted", "atomic-live:hide", "atomic-live:mic", "atomic-live:point", "atomic-live:screen", "atomic-live:show", "atomic-live:status"]);
    expect([...s.handlers.keys()]).toContain("atomic-live-hud:action");
  });

  it("show opens a click-through overlay and a HUD, takes Esc, and reports the screen in pixels", async () => {
    const s = setup();
    const screen = await s.invoke("atomic-live:show", { botName: "Atlas", strings: { pause: "Pausa", bogus: "x" } });
    expect(screen).toEqual({ width: 2880, height: 1800 });
    const [overlay, hud] = s.windows;
    expect(overlay.ignoreMouse).toBe(true);
    expect(overlay.options.focusable).toBe(false);
    expect(overlay.options.webPreferences).toMatchObject({ contextIsolation: true, sandbox: true, nodeIntegration: false });
    expect(hud.file).toMatch(/atomic-live-hud\.html$/);
    expect(hud.webContents.sent.at(-1)).toEqual(["atomic-live-hud:status", { state: "active", label: "Atlas", detail: "", shield: null, voiceMode: "off", speaking: false, receipts: [], strings: { pause: "Pausa" } }]);
    expect(s.shortcuts.has("Escape")).toBe(true);
    expect(s.controller.state()).toBe("active");
  });

  it("points the overlay in points, not pixels", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    await s.invoke("atomic-live:point", { x: 1440, y: 900, label: "Scrolled down" });
    expect(s.windows[0].webContents.sent.at(-1)).toEqual(["atomic-live-overlay:point", { x: 720, y: 450, label: "Scrolled down" }]);
  });

  it("accepts HUD actions only from the HUD window", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    const hud = s.windows[1];
    expect(await s.invoke("atomic-live-hud:action", { type: "pause" }, new FakeContents())).toBe(false);
    expect(await s.invoke("atomic-live-hud:action", { type: "launch-missiles" }, hud.webContents)).toBe(false);
    expect(await s.invoke("atomic-live-hud:action", { type: "utterance", text: "  scroll down  " }, hud.webContents)).toBe(true);
    expect(await s.invoke("atomic-live-hud:action", { type: "pause" }, hud.webContents)).toBe(true);
    expect(await s.invoke("atomic-live-hud:action", { type: "utterance", text: "   " }, hud.webContents)).toBe(false);
    expect(s.events()).toEqual([{ type: "utterance", text: "scroll down" }, { type: "pause", reason: "hud" }]);
  });

  it("passes the HUD's mic buttons to the renderer", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    const hud = s.windows[1];
    expect(await s.invoke("atomic-live-hud:action", { type: "mute" }, hud.webContents)).toBe(true);
    expect(await s.invoke("atomic-live-hud:action", { type: "unmute" }, hud.webContents)).toBe(true);
    expect(await s.invoke("atomic-live-hud:action", { type: "mic-retry" }, hud.webContents)).toBe(true);
    expect(await s.invoke("atomic-live-hud:action", { type: "mute" }, new FakeContents())).toBe(false);
    expect(s.events()).toEqual([
      { type: "mic", action: "mute" }, { type: "mic", action: "unmute" }, { type: "mic", action: "retry" },
    ]);
  });

  it("shows the mic state and heard words on the HUD only, capped and validated", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas", strings: { mute: "Stumm", listening: "Hört zu", bogus: "x" } });
    const hud = s.windows[1];
    expect(hud.webContents.sent.at(-1)[1].strings).toEqual({ mute: "Stumm", listening: "Hört zu" });
    expect(await s.invoke("atomic-live:mic", { mic: "hearing", heard: "open up calendar" })).toBe(true);
    expect(hud.webContents.sent.at(-1)).toEqual(["atomic-live-hud:mic", { mic: "hearing", heard: "open up calendar" }]);
    expect(await s.invoke("atomic-live:mic", { mic: "hearing", heard: "x".repeat(500) })).toBe(true);
    expect(hud.webContents.sent.at(-1)[1].heard).toHaveLength(200);
    expect(await s.invoke("atomic-live:mic", { mic: "recording-everything" })).toBe(false);
    expect(s.events()).toEqual([]);
  });

  it("Esc pauses, a quick second Esc stops, and a paused session gives Esc back", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    s.shortcuts.get("Escape")();
    await s.invoke("atomic-live:status", { state: "paused", label: "Atlas", detail: "Paused" });
    expect(s.shortcuts.has("Escape")).toBe(true);
    s.tick(100);
    s.shortcuts.get("Escape")();
    expect(s.events()).toEqual([{ type: "pause", reason: "escape" }, { type: "stop" }]);
    s.tick(KILL_WINDOW_MS + 100);
    s.timers.filter((t) => t.kind === "timeout" && !t.cleared).forEach((t) => t.fn());
    expect(s.shortcuts.has("Escape")).toBe(false);
  });

  it("yields to the person while waiting, not over the HUD, and not during the bot's turn", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    s.controller.sampleGuard();
    s.tick(300);
    s.move(400, 600);
    s.controller.sampleGuard();
    expect(s.events()).toEqual([{ type: "human" }]);
    // Moving into the HUD to type is not taking over.
    s.tick(300);
    s.move(700, 60);
    s.controller.sampleGuard();
    expect(s.events()).toHaveLength(1);
    // The bot's planned turn moves the cursor itself.
    await s.invoke("atomic-live:status", { state: "working", label: "Atlas", detail: "Working" });
    s.tick(300);
    s.move(1000, 800);
    s.controller.sampleGuard();
    expect(s.events()).toHaveLength(1);
  });

  it("the bot's own instant input is not the person", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    s.controller.sampleGuard();
    await s.invoke("atomic-live:bot-acted");
    s.tick(100);
    s.setIdle(0);
    s.controller.sampleGuard();
    expect(s.events()).toEqual([]);
  });

  it("reports only that the screen changed", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    await s.controller.sampleFrame();
    await s.controller.sampleFrame();
    expect(s.events()).toEqual([]);
    s.setThumb(250);
    await s.controller.sampleFrame();
    expect(s.events()).toEqual([{ type: "screen-changed" }]);
  });

  it("hide closes both windows, stops the monitors and frees Esc", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    await s.invoke("atomic-live:hide");
    expect(s.windows.every((w) => w.destroyed)).toBe(true);
    expect(s.shortcuts.has("Escape")).toBe(false);
    expect(s.timers.filter((t) => t.kind === "interval").every((t) => t.cleared)).toBe(true);
    expect(s.controller.state()).toBe("off");
  });
  it("enables OS content protection on HUD and overlay by default, with allowCapture opt-out", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    expect(s.windows.every((w) => w.contentProtected === true)).toBe(true);

    // Opt-out via allowCapture
    const s2 = setup({ allowCapture: true });
    await s2.invoke("atomic-live:show", { botName: "Atlas" });
    expect(s2.windows.every((w) => w.contentProtected === false)).toBe(true);
  });

  it("does not shield password managers, but shields incognito windows before capturing a screen frame", async () => {
    // Regression: a vault stays open while working, so it must never pause Live.
    let windowTitles = ["1Password — All Vaults"];
    const s = setup({ getWindowTitles: async () => windowTitles });
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    await s.controller.sampleFrame();
    expect(s.events().filter((e) => e.type === "shield" && e.blocked)).toEqual([]);
    // An incognito window still shields, and leaving it clears the shield.
    windowTitles = ["Google Chrome — Incognito"];
    await s.controller.sampleFrame();
    expect(s.events().at(-1)).toEqual({
      type: "shield",
      blocked: true,
      kind: "incognito",
      reason: "Incognito Shield paused Atomic Live while a private browser window is active.",
    });
    windowTitles = ["Notes"];
    await s.controller.sampleFrame();
    expect(s.events().at(-1)).toEqual({ type: "shield", blocked: false });
  });

});

describe("Atomic Live HUD resize", () => {
  it("fits the HUD window to its content from the HUD window only, keeping its top centre", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    const hud = s.windows[1];
    const before = hud.getBounds();
    expect(await s.invoke("atomic-live-hud:resize", { width: 368, height: 268 }, new FakeContents())).toBe(false);
    expect(hud.boundsSet).toBeUndefined();
    expect(await s.invoke("atomic-live-hud:resize", { width: 368, height: 268 }, hud.webContents)).toBe(true);
    const after = hud.getBounds();
    expect(after.width).toBe(368);
    expect(after.height).toBe(268);
    expect(after.y).toBe(before.y);
    expect(after.x + after.width / 2).toBeCloseTo(before.x + before.width / 2, 0);
  });

  it("clamps the size, ignores junk, and keeps the HUD on the work area", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas" });
    const hud = s.windows[1];
    expect(await s.invoke("atomic-live-hud:resize", { width: "wide", height: 200 }, hud.webContents)).toBe(false);
    await s.invoke("atomic-live-hud:resize", { width: 5000, height: 5000 }, hud.webContents);
    expect(hud.getBounds()).toMatchObject(HUD_MAX_SIZE);
    await s.invoke("atomic-live-hud:resize", { width: 1, height: 1 }, hud.webContents);
    expect(hud.getBounds()).toMatchObject(HUD_MIN_SIZE);
    hud.setBounds({ x: 1400, y: 880, width: 180, height: 176 });
    await s.invoke("atomic-live-hud:resize", { width: 368, height: 268 }, hud.webContents);
    const box = hud.getBounds();
    expect(box.x + box.width).toBeLessThanOrEqual(1440);
    expect(box.y + box.height).toBeLessThanOrEqual(900);
  });

  it("passes the pill's short status words through to the HUD", async () => {
    const s = setup();
    await s.invoke("atomic-live:show", { botName: "Atlas", strings: { statusListening: "Hört zu", statusThinking: "Denkt nach" } });
    expect(s.windows[1].webContents.sent.at(-1)[1].strings).toEqual({ statusListening: "Hört zu", statusThinking: "Denkt nach" });
  });
});

describe("Atomic Live HUD and overlay pages", () => {
  const page = (name) => readFileSync(fileURLToPath(new URL("./" + name, import.meta.url)), "utf8");

  it("load their scripts from files under a CSP with no inline script", () => {
    for (const [html, js] of [["atomic-live-hud.html", "atomic-live-hud.js"], ["atomic-live-overlay.html", "atomic-live-overlay.js"]]) {
      const source = page(html);
      const csp = source.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? "";
      expect(csp).toMatch(/default-src 'none'/);
      expect(csp).toMatch(/script-src 'self'(?:;|$)/);
      expect(csp.match(/script-src([^;]*)/)?.[1]).not.toContain("unsafe");
      expect(source).toContain('<script src="' + js + '"></script>');
      expect(source).not.toMatch(/<script>|<\\\/script>/);
      expect(page(js).length).toBeGreaterThan(0);
    }
  });

  it("gives the HUD a mic toggle, a level indicator, a Send button and a retry", () => {
    const source = page("atomic-live-hud.html");
    for (const id of ['id="mic"', 'id="wave"', 'id="send"', 'id="retry"', 'id="text"', 'id="shield"']) expect(source).toContain(id);
    for (const id of ['id="stop"', 'id="toggle"', 'id="status"', 'id="controls"', 'id="detail"']) expect(source).toContain(id);
  });

  it("shows Chibi's own art in a scalloped aura over a status pill with the round Stop button", () => {
    const source = page("atomic-live-hud.html");
    expect(source).toContain('src="atomic-live-chibi.png"');
    expect(source).toContain('<script src="atomic-live-hud.js"></' + 'script>');
    expect(source).toMatch(/class="glass a"/);
    expect(source).toMatch(/class="stop"/);
    expect(source).toMatch(/aria-controls="controls"/);
  });

  it("moves the emblem differently per state and holds still for reduced motion", () => {
    const source = page("atomic-live-hud.html");
    for (const mood of ["listening", "hearing", "thinking", "paused", "muted", "off"]) {
      expect(source).toContain('[data-mood="' + mood + '"]');
    }
    const reduced = source.slice(source.indexOf("@media (prefers-reduced-motion: reduce)"));
    expect(reduced).toContain("animation: none !important");
    const script = page("atomic-live-hud.js");
    for (const mood of ["listening", "hearing", "thinking", "paused", "muted", "off"]) expect(script).toContain('"' + mood + '"');
    expect(script).toContain("window.atomicLive.resize");
    expect(script).toContain('act("stop")');
  });

  it("keeps the Hover HUD's voice badge, shield badge, Interrupt button and timed receipts in the Chibi HUD", () => {
    const source = page("atomic-live-hud.html");
    for (const id of ['id="voice-mode"', 'id="shield"', 'id="barge"', 'id="receipts"']) expect(source).toContain(id);
    const script = page("atomic-live-hud.js");
    expect(script).toContain('act("barge-in")');
    for (const key of ["voiceMode", "shield", "speaking", "receipts", "duplex", "localVoice", "bargeIn", "incognitoShield"]) {
      expect(script).toContain(key);
    }
  });

  it("ships the Chibi art beside the HUD", () => {
    const png = readFileSync(fileURLToPath(new URL("./atomic-live-chibi.png", import.meta.url)));
    expect(png.subarray(1, 4).toString()).toBe("PNG");
    expect(png.readUInt32BE(16)).toBe(192);
    const script = page("atomic-live-hud.js");
    expect(script).toContain("window.atomicLive.onMic(");
    expect(script).not.toMatch(/console\.|innerHTML|localStorage|fetch\(/);
  });

  it("forwards duplex voiceMode, speaking, bounded receipts, and barge-in HUD actions", () => {
    const s = setup();
    s.controller.show(s.renderer, { botName: "Atlas", strings: { duplex: "Duplex", bargeIn: "Interrupt" } });
    const { hud } = s.controller.windows();
    s.controller.status({
      state: "working",
      label: "Atlas",
      detail: "Clicked Settings",
      voiceMode: "duplex",
      speaking: true,
      receipts: [
        { label: "r1", durationMs: 5, outcome: "ok" },
        { label: "r2", durationMs: 12, outcome: "ok" },
        { label: "r3", durationMs: 18, outcome: "ok" },
        { label: "r4", durationMs: 22, outcome: "shielded" },
      ],
    });
    const sent = hud.webContents.sent.at(-1);
    expect(sent[0]).toBe("atomic-live-hud:status");
    expect(sent[1].voiceMode).toBe("duplex");
    expect(sent[1].speaking).toBe(true);
    expect(sent[1].receipts).toEqual([
      { label: "r2", durationMs: 12, outcome: "ok" },
      { label: "r3", durationMs: 18, outcome: "ok" },
      { label: "r4", durationMs: 22, outcome: "shielded" },
    ]);
    expect(s.controller.hudAction(hud.webContents, { type: "barge-in" })).toBe(true);
    expect(s.events().at(-1)).toEqual({ type: "barge-in" });
  });
});
