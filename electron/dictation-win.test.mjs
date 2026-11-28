// Atomic Dictation on Windows (electron/dictation-win.mjs): the shortcut
// default and its conflicts, the per-app pass-through, a take end to end with
// a fake helper, and (on a Windows runner) the real PowerShell helper's
// self-check, which compiles its C# with Windows' own compiler.
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { DEFAULT_SYSTEM_SHORTCUT, knownConflicts, validateSystemShortcut, windowsAccelerator } from "./dictation-settings.mjs";
import { createWindowsDictation, joinChunk, passThroughFor, windowsHelperArgs, windowsHelperPath } from "./dictation-win.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function fakeShortcuts({ taken = [] } = {}) {
  const held = new Map();
  const calls = [];
  return {
    held,
    calls,
    register(accelerator, callback) {
      calls.push(["register", accelerator]);
      if (taken.includes(accelerator) || held.has(accelerator)) return false;
      held.set(accelerator, callback);
      return true;
    },
    unregister(accelerator) {
      calls.push(["unregister", accelerator]);
      held.delete(accelerator);
    },
    press(accelerator) {
      held.get(accelerator)?.();
    },
  };
}

function fakeHelper() {
  const proc = new EventEmitter();
  proc.sent = [];
  proc.stdin = { writable: true, write: (line) => { proc.sent.push(JSON.parse(line)); return true; } };
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.kill = () => proc.emit("exit", 0);
  proc.say = (message) => proc.stdout.emit("data", `${JSON.stringify(message)}\n`);
  proc.types = () => proc.sent.map((m) => m.type);
  return proc;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Windows dictation settings", () => {
  it("defaults to Ctrl+D, the in-app chord, held through RegisterHotKey as Control+D", () => {
    expect(DEFAULT_SYSTEM_SHORTCUT).toBe("Mod+D");
    expect(validateSystemShortcut("Mod+D", "win32")).toEqual({ ok: true, shortcut: "Mod+D" });
    expect(windowsAccelerator("Mod+D")).toBe("Control+D");
    expect(windowsAccelerator("Shift+Mod+D")).toBe("Control+Shift+D");
    expect(windowsAccelerator("Alt+Shift+D")).toBe("Alt+Shift+D");
  });

  it("refuses Windows' own chords, everyday Ctrl chords, AltGr chords and the macOS Control token", () => {
    for (const chord of ["Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Mod+Y", "Mod+S", "Mod+A", "Alt+F4", "Alt+Space", "Mod+Space"]) {
      expect(validateSystemShortcut(chord, "win32"), chord).toEqual({ ok: false, reason: "reserved" });
    }
    expect(validateSystemShortcut("Alt+Mod+E", "win32")).toEqual({ ok: false, reason: "altGr" });
    expect(validateSystemShortcut("Alt+Mod+F9", "win32")).toEqual({ ok: true, shortcut: "Alt+Mod+F9" });
    expect(validateSystemShortcut("Ctrl+D", "win32")).toEqual({ ok: false, reason: "invalid" });
    expect(validateSystemShortcut("Shift+D", "win32")).toEqual({ ok: false, reason: "needsControlOrOption" });
    // macOS rules are unchanged
    expect(validateSystemShortcut("Ctrl+D")).toEqual({ ok: true, shortcut: "Ctrl+D" });
  });

  it("lists the Windows apps whose own Ctrl+D the chord takes over, by image name", () => {
    const ids = knownConflicts("Mod+D", "win32").map((app) => app.bundleId);
    expect(ids).toEqual(expect.arrayContaining(["explorer.exe", "outlook.exe", "chrome.exe", "msedge.exe", "excel.exe", "winword.exe"]));
    expect(knownConflicts("Mod+D").map((app) => app.bundleId)).toContain("com.apple.Safari");
    expect(knownConflicts("Shift+Mod+D", "win32")).toEqual([]);
  });

  it("joins phrases with one space and lets the chord through only in switched-off apps", () => {
    expect(joinChunk("  Hello   there ", { first: true })).toBe("Hello there");
    expect(joinChunk("General Kenobi", { first: false })).toBe(" General Kenobi");
    expect(joinChunk("   ", { first: false })).toBe("");
    const settings = { disabledApps: ["explorer.exe"] };
    expect(passThroughFor(settings, { bundleId: "explorer.exe" })).toBe(true);
    expect(passThroughFor(settings, { bundleId: "notepad.exe" })).toBe(false);
    expect(passThroughFor(settings, null)).toBe(false);
  });

  it("runs the helper with powershell.exe -STA, from Resources when packaged", () => {
    expect(windowsHelperArgs("C:\\A\\atomic-dictation.ps1")).toEqual(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", "C:\\A\\atomic-dictation.ps1"]);
    expect(windowsHelperPath({ isPackaged: true, resourcesPath: "R", appPath: "A" })).toBe(path.join("R", "atomic-dictation", "atomic-dictation.ps1"));
    expect(windowsHelperPath({ isPackaged: false, resourcesPath: "R", appPath: "A" })).toBe(path.join("A", "electron", "resources", "windows", "atomic-dictation.ps1"));
  });
});

describe("Windows dictation controller", () => {
  let dir;
  let script;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "atomic-dictation-win-"));
    script = path.join(dir, "atomic-dictation.ps1");
    writeFileSync(script, "# test\n");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup({ taken = [], cleanup = null } = {}) {
    const shortcuts = fakeShortcuts({ taken });
    const helper = fakeHelper();
    const requests = [];
    const clipboard = [];
    const hud = [];
    let clock = 1_000;
    const dictation = createWindowsDictation({
      userData: dir,
      scriptPath: script,
      globalShortcut: shortcuts,
      openExternal: async () => {},
      writeClipboard: (text) => clipboard.push(text),
      hud: { show: (text) => hud.push(text), hide: () => {} },
      spawnHelper: () => helper,
      serverRequest: async (method, route, body) => {
        requests.push([method, route, body]);
        if (route === "/api/dictation/cleanup" && cleanup) return { ok: true, status: 200, body: { text: cleanup(body.text), source: "apple" } };
        return { ok: true, status: 200, body: { enabled: false } };
      },
      windowsRelease: "10.0.22631",
      now: () => (clock += 1_000),
    });
    return { dictation, shortcuts, helper, requests, clipboard, hud };
  }

  it("is supported on Windows 10 and later with the helper present, and says not-built without it", () => {
    const { dictation } = setup();
    expect(dictation.state().support).toBe("ok");
    expect(dictation.state().platform).toBe("win32");
    rmSync(script);
    expect(dictation.state().support).toBe("not-built");
  });

  it("holds Ctrl+D once dictation is on, and lets go when it is turned off", async () => {
    const { dictation, shortcuts, helper } = setup();
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "Microsoft Speech Recognizer 8.0 for Windows (English - US)" }] });
    expect(shortcuts.held.has("Control+D")).toBe(true);
    const state = dictation.state();
    expect(state.settings.shortcut).toBe("Mod+D");
    expect(state.status.hotkey).toMatchObject({ registered: true });
    expect(state.status.engine).toMatchObject({ active: "windows", windows: { languages: ["en-US"] } });
    await dictation.set({ enabled: false });
    expect(shortcuts.held.size).toBe(0);
    expect(helper.types()).toContain("quit");
  });

  it("reports a chord another program holds as taken, and a rebind moves the hotkey", async () => {
    const { dictation, shortcuts, helper } = setup({ taken: ["Control+D"] });
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [] });
    expect(dictation.state().status.hotkey).toMatchObject({ registered: false, error: "taken" });
    expect(dictation.state().status.engine.unsupported).toBe(true);
    await dictation.set({ shortcut: "Shift+Mod+D" });
    expect(shortcuts.held.has("Control+Shift+D")).toBe(true);
    expect(dictation.state().status.hotkey.error).toBeUndefined();
    expect(dictation.state().settings.shortcutChosen).toBe(true);
    await expect(dictation.set({ shortcut: "Mod+C" })).rejects.toMatchObject({ code: "reserved" });
    await expect(dictation.set({ shortcut: "Alt+Mod+D" })).rejects.toMatchObject({ code: "altGr" });
    await expect(dictation.set({ trigger: "rightOption" })).rejects.toThrow(/trigger/);
  });

  it("lets Ctrl+D through while a switched-off app is in front, and takes it back after", async () => {
    const { dictation, shortcuts, helper } = setup();
    await dictation.set({ enabled: true, appEnabled: { bundleId: "explorer.exe", enabled: false } });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    helper.say({ type: "foreground", app: { bundleId: "explorer.exe", name: "Windows Explorer" } });
    expect(shortcuts.held.has("Control+D")).toBe(false);
    expect(dictation.state().status.hotkey.passThrough).toBe(true);
    helper.say({ type: "foreground", app: { bundleId: "notepad.exe", name: "Notepad" } });
    expect(shortcuts.held.has("Control+D")).toBe(true);
    expect(dictation.state().status.hotkey.passThrough).toBe(false);
  });

  it("runs a take: Esc only while listening, phrases auto-corrected and typed in order, app remembered", async () => {
    const { dictation, shortcuts, helper, requests } = setup({ cleanup: (text) => `${text}.` });
    await dictation.set({ enabled: true });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    helper.say({ type: "foreground", app: { bundleId: "notepad.exe", name: "Notepad" } });
    expect(shortcuts.held.has("Escape")).toBe(false);

    shortcuts.press("Control+D");
    expect(helper.types()).toContain("start");
    expect(shortcuts.held.has("Escape")).toBe(true);
    expect(dictation.state().status.phase).toBe("recording");

    helper.say({ type: "partial", text: "hello" });
    helper.say({ type: "final", text: "Hello there", confidence: 0.9 });
    helper.say({ type: "final", text: "general kenobi", confidence: 0.8 });
    await flush(); await flush();
    let inserts = helper.sent.filter((m) => m.type === "insert");
    expect(inserts.map((m) => m.text)).toEqual(["Hello there."]);
    helper.say({ type: "inserted", id: inserts[0].id });
    await flush(); await flush();
    inserts = helper.sent.filter((m) => m.type === "insert");
    expect(inserts.map((m) => m.text)).toEqual(["Hello there.", " general kenobi."]);
    // auto-correct got the earlier phrase as read-only context and the app
    const second = requests.filter(([, route]) => route === "/api/dictation/cleanup")[1][2];
    expect(second).toMatchObject({ text: "general kenobi", context: ["Hello there."], app: { bundleId: "notepad.exe" }, allowSubscriptions: false });
    helper.say({ type: "inserted", id: inserts[1].id });

    shortcuts.press("Control+D");
    expect(helper.types()).toContain("stop");
    expect(shortcuts.held.has("Escape")).toBe(false);
    helper.say({ type: "ended", cancelled: false });
    await flush(); await flush();
    expect(dictation.state().status.phase).toBe("idle");
    expect(dictation.state().settings.recentApps).toEqual([{ bundleId: "notepad.exe", name: "Notepad" }]);
  });

  it("never types into another app: phrases wait, then go to the clipboard if the take ends away", async () => {
    const { dictation, shortcuts, helper, clipboard } = setup();
    await dictation.set({ enabled: true, autoCorrect: false });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    helper.say({ type: "foreground", app: { bundleId: "notepad.exe", name: "Notepad" } });
    shortcuts.press("Control+D");
    helper.say({ type: "foreground", app: { bundleId: "chrome.exe", name: "Google Chrome" } });
    helper.say({ type: "final", text: "Not for Chrome", confidence: 0.9 });
    await flush(); await flush();
    expect(helper.sent.filter((m) => m.type === "insert")).toEqual([]);
    shortcuts.press("Control+D");
    helper.say({ type: "ended", cancelled: false });
    await flush(); await flush();
    expect(helper.sent.filter((m) => m.type === "insert")).toEqual([]);
    expect(clipboard).toEqual(["Not for Chrome"]);
    expect(dictation.state().lastError.code).toBe("held-on-clipboard");
  });

  it("Esc cancels: nothing more is typed from that take", async () => {
    const { dictation, shortcuts, helper } = setup();
    await dictation.set({ enabled: true, autoCorrect: false });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    shortcuts.press("Control+D");
    shortcuts.press("Escape");
    expect(helper.types()).toContain("cancel");
    helper.say({ type: "final", text: "too late", confidence: 0.9 });
    await flush();
    expect(helper.sent.filter((m) => m.type === "insert")).toEqual([]);
  });

  it("a password box refuses the text and says so; a blocked microphone shows as denied", async () => {
    const { dictation, shortcuts, helper, clipboard } = setup();
    await dictation.set({ enabled: true, autoCorrect: false });
    helper.say({ type: "hello", version: "1", recognizers: [{ culture: "en-US", name: "x" }] });
    shortcuts.press("Control+D");
    helper.say({ type: "final", text: "hunter2", confidence: 0.9 });
    await flush(); await flush();
    const insert = helper.sent.find((m) => m.type === "insert");
    helper.say({ type: "insertFailed", id: insert.id, code: "secure-field" });
    await flush(); await flush();
    expect(clipboard).toEqual([]);
    expect(dictation.state().lastError.code).toBe("secure-field");
    helper.say({ type: "ended", cancelled: false });
    await flush(); await flush();
    shortcuts.press("Control+D");
    helper.say({ type: "error", code: "microphone-failed" });
    expect(dictation.state().status.permissions.microphone).toBe("denied");
    expect(dictation.state().status.phase).toBe("idle");
  });
});

// The real helper on a Windows runner: Add-Type compiles the C# with the
// .NET Framework compiler (C# 5), so a syntax slip fails here, not on a PC.
describe.runIf(process.platform === "win32")("Windows dictation helper script", () => {
  it("compiles and reports what this PC offers", () => {
    const out = execFileSync("powershell.exe", windowsHelperArgs(path.join(here, "resources", "windows", "atomic-dictation.ps1"), { check: true }), { encoding: "utf8", timeout: 120_000, windowsHide: true });
    const line = out.split(/\r?\n/).find((l) => l.trim().startsWith("{"));
    const report = JSON.parse(line);
    expect(report).toMatchObject({ type: "check", version: "1", apartment: "STA" });
    expect(Array.isArray(report.recognizers)).toBe(true);
  }, 150_000);
});
