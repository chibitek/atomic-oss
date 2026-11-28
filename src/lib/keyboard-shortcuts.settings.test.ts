import { describe, expect, it } from "vitest";
import { SHORTCUT_GROUPS, shortcutKeysForPlatform, shouldOpenSettings } from "./keyboard-shortcuts";

const key = (overrides: Partial<Parameters<typeof shouldOpenSettings>[0]> = {}) => ({
  key: ",", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, isComposing: false, ...overrides,
});

describe("Settings shortcut", () => {
  it("is listed on the shortcuts sheet as Mod+comma", () => {
    const item = SHORTCUT_GROUPS.flatMap((group) => group.items).find((entry) => entry.id === "open-settings");
    expect(item?.description).toBe("Open Settings");
    expect(shortcutKeysForPlatform(item!, true)).toEqual(["⌘", ","]);
    expect(shortcutKeysForPlatform(item!, false)).toEqual(["Ctrl", ","]);
  });

  it("opens Settings on Ctrl+comma and Cmd+comma in the web UI, Windows and Linux", () => {
    expect(shouldOpenSettings(key({ ctrlKey: true }), false)).toBe(true);
    expect(shouldOpenSettings(key({ metaKey: true }), false)).toBe(true);
  });

  it("ignores a bare comma, other chords, composition and handled events", () => {
    expect(shouldOpenSettings(key(), false)).toBe(false);
    expect(shouldOpenSettings(key({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(shouldOpenSettings(key({ ctrlKey: true, altKey: true }), false)).toBe(false);
    expect(shouldOpenSettings(key({ ctrlKey: true, key: "." }), false)).toBe(false);
    expect(shouldOpenSettings(key({ ctrlKey: true, isComposing: true }), false)).toBe(false);
    expect(shouldOpenSettings(key({ ctrlKey: true, defaultPrevented: true }), false)).toBe(false);
  });

  it("leaves the chord to the application menu in the macOS desktop app, so it fires once", () => {
    expect(shouldOpenSettings(key({ metaKey: true }), true)).toBe(false);
  });
});
