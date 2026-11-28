import { describe, expect, it } from "vitest";

import { en } from "@/locales";
import { DEFAULT_DICTATION_SHORTCUT } from "./dictation-shortcut";
import {
  DEFAULT_SYSTEM_SHORTCUT, HUD_IDS, conflictActionKey, dictationErrorKey, dictationStatus, formatShortcut, hudStrings, inAppShortcut, shortcutFromEvent, shortcutRefusalKey,
} from "./system-dictation";

const key = (code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) =>
  ({ code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods });

function state(overrides: Partial<DesktopDictationState> = {}, status: Partial<NonNullable<DesktopDictationState["status"]>> = {}): DesktopDictationState {
  return {
    support: "ok",
    connected: true,
    lastError: null,
    hipaa: { enabled: false, source: null, locked: false },
    settings: { enabled: true, trigger: "chord", shortcut: "Mod+D", engine: "auto", autoCorrect: true, useSubscriptions: false,
      disabledApps: [], recentApps: [], vocabulary: [] },
    status: { phase: "idle", permissions: { microphone: "granted", accessibility: "granted" }, engine: { active: "apple" }, hotkey: { registered: true }, ...status },
    ...overrides,
  };
}

describe("system dictation shortcut", () => {
  it("records chords in the in-app shortcut's token format", () => {
    expect(shortcutFromEvent(key("Space", { ctrlKey: true, altKey: true }))).toBe("Ctrl+Alt+Space");
    expect(shortcutFromEvent(key("KeyK", { metaKey: true, shiftKey: true }))).toBe("Shift+Mod+K");
    expect(shortcutFromEvent(key("ShiftLeft", { shiftKey: true }))).toBeNull();
    expect(formatShortcut("Ctrl+Alt+Space")).toBe("⌃⌥Space");
    expect(formatShortcut("Mod+D")).toBe("⌘D");
  });

  // electron/dictation-settings.node-test.mjs checks Electron main agrees.
  it("defaults to Command+D, the in-app chord", () => {
    expect(DEFAULT_SYSTEM_SHORTCUT).toBe("Mod+D");
    expect(DEFAULT_SYSTEM_SHORTCUT).toBe(DEFAULT_DICTATION_SHORTCUT);
  });

  it("words every kind of clash in English", () => {
    for (const action of ["bookmark", "duplicate", "fillDown", "font"] as const) expect(en).toHaveProperty(conflictActionKey(action));
  });

  it("names why main refused a shortcut", () => {
    expect(shortcutRefusalKey("Error invoking remote method 'dictation:set': Error: That shortcut can't be used (reserved).")).toBe("dictation.shortcut.reserved");
    expect(shortcutRefusalKey("can't be used (needsControlOrOption)")).toBe("dictation.shortcut.needsControlOrOption");
    expect(shortcutRefusalKey("something else")).toBe("dictation.shortcut.invalid");
  });

  it("reads the in-app shortcut, Cmd+D when unset or unreadable", () => {
    expect(inAppShortcut(() => "Ctrl+Alt+D")).toBe("Ctrl+Alt+D");
    expect(inAppShortcut(() => "")).toBe("Mod+D");
    expect(inAppShortcut(() => { throw new Error("blocked"); })).toBe("Mod+D");
    expect(inAppShortcut()).toBe("Mod+D");
  });
});

describe("dictation status line", () => {
  it("is ready with the shortcut once everything is in place", () => {
    expect(dictationStatus(state())).toEqual({ key: "dictation.status.ready", tone: "ok", params: { shortcut: "⌘D" } });
    expect(dictationStatus(state({ settings: { ...state().settings!, trigger: "rightOption" } }, { permissions: { microphone: "granted", accessibility: "granted", inputMonitoring: "granted" } })).key)
      .toBe("dictation.status.readyHold");
  });

  it("names the missing permission before anything else, never the engine", () => {
    expect(dictationStatus(state({}, { permissions: { microphone: "denied", accessibility: "granted" }, engine: { needsDownload: "parakeet" } })).key).toBe("dictation.status.needsMicrophone");
    expect(dictationStatus(state({}, { permissions: { microphone: "granted", accessibility: "denied" } })).key).toBe("dictation.status.needsAccessibility");
    expect(dictationStatus(state({ settings: { ...state().settings!, trigger: "rightOption" } })).key).toBe("dictation.status.needsInputMonitoring");
  });

  it("covers shortcut, engine, off and unsupported states", () => {
    expect(dictationStatus(state({}, { hotkey: { error: "taken" } })).key).toBe("dictation.status.shortcutTaken");
    expect(dictationStatus(state({}, { hotkey: { registered: false, passThrough: true } }))).toEqual({ key: "dictation.status.passThrough", tone: "off", params: { shortcut: "⌘D" } });
    expect(dictationStatus(state({}, { engine: { downloading: { engine: "parakeet", fraction: 0.42 } } }))).toMatchObject({ key: "dictation.status.downloading", params: { percent: 42 } });
    expect(dictationStatus(state({}, { engine: { needsDownload: "parakeet" } })).key).toBe("dictation.status.needsDownload");
    expect(dictationStatus(state({ connected: false })).key).toBe("dictation.status.starting");
    expect(dictationStatus(state({ settings: { ...state().settings!, enabled: false } })).key).toBe("dictation.status.off");
    expect(dictationStatus(state({ support: "intel" })).key).toBe("dictation.support.intel");
  });

  it("every key it can return exists in English", () => {
    for (const support of ["platform", "os-too-old", "intel", "not-built"]) expect(en).toHaveProperty(`dictation.support.${support}`);
    for (const id of HUD_IDS) expect(en).toHaveProperty(`dictation.hud.${id}`);
    for (const code of ["microphone-denied", "paste-failed", "nope"]) expect(en).toHaveProperty(dictationErrorKey(code));
    expect(Object.keys(hudStrings())).toEqual([...HUD_IDS]);
  });
});

describe("system dictation on Windows", () => {
  const windows = (status: Partial<NonNullable<DesktopDictationState["status"]>> = {}) =>
    state({ platform: "win32" }, { permissions: { microphone: "not-determined" }, engine: { active: "windows", windows: { supported: true, installed: true, languages: ["en-US"] } }, ...status });

  it("records and shows Ctrl chords; the Windows key never records", () => {
    expect(shortcutFromEvent(key("KeyD", { ctrlKey: true }), "win32")).toBe("Mod+D");
    expect(shortcutFromEvent(key("KeyD", { ctrlKey: true, shiftKey: true }), "win32")).toBe("Shift+Mod+D");
    expect(shortcutFromEvent(key("KeyD", { metaKey: true }), "win32")).toBeNull();
    expect(formatShortcut("Mod+D", "win32")).toBe("Ctrl+D");
    expect(formatShortcut("Shift+Mod+D", "win32")).toBe("Ctrl+Shift+D");
  });

  it("is ready with Ctrl+D without asking for Accessibility or Input Monitoring", () => {
    expect(dictationStatus(windows())).toEqual({ key: "dictation.status.readyWindows", tone: "ok", params: { shortcut: "Ctrl+D" } });
    expect(dictationStatus(windows({ permissions: { microphone: "denied" } })).key).toBe("dictation.status.needsMicrophoneWindows");
    expect(dictationStatus(windows({ hotkey: { registered: false, error: "taken" } })).key).toBe("dictation.status.shortcutTakenWindows");
    expect(dictationStatus(windows({ engine: { unsupported: true } })).key).toBe("dictation.status.windowsSpeechMissing");
    expect(dictationStatus(windows({ hotkey: { registered: false, passThrough: true } })).key).toBe("dictation.status.passThrough");
    expect(dictationStatus({ ...windows(), support: "not-built" }).key).toBe("dictation.support.windowsNotBuilt");
  });

  it("words Windows refusals and Windows clashes", () => {
    expect(shortcutRefusalKey("That shortcut can't be used (reserved).", "win32")).toBe("dictation.shortcut.reservedWindows");
    expect(shortcutRefusalKey("That shortcut can't be used (altGr).", "win32")).toBe("dictation.shortcut.altGr");
    for (const action of ["delete", "nextMatch", "endOfInput"] as const) expect(en[conflictActionKey(action)]).toBeTruthy();
    for (const id of ["windowsNotBuilt"]) expect(en[`dictation.support.${id}` as keyof typeof en]).toBeTruthy();
    expect(en[dictationErrorKey("held-on-clipboard")]).toBeTruthy();
  });
});
