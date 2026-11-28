import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  DEFAULT_SETTINGS,
  applySettingsPatch,
  cleanHudStrings,
  DEFAULT_IN_APP_SHORTCUT,
  DEFAULT_SYSTEM_SHORTCUT,
  helperConfig,
  hotkeySpec,
  knownConflicts,
  normalizeSettings,
  rememberApp,
  supportReason,
  validateSystemShortcut,
} from "./dictation-settings.mjs";

test("the default is off, Command+D, on-device auto-correct, no subscriptions", () => {
  const settings = normalizeSettings(undefined);
  assert.deepEqual(settings, { ...DEFAULT_SETTINGS, disabledApps: [], recentApps: [], vocabulary: [] });
  assert.equal(DEFAULT_SYSTEM_SHORTCUT, "Mod+D");
  assert.equal(settings.shortcut, "Mod+D");
  // kVK_ANSI_D = 2, Command.
  assert.deepEqual(hotkeySpec(settings), { kind: "chord", keyCode: 2, modifiers: ["command"] });
  assert.equal(settings.useSubscriptions, false);
  assert.equal(settings.shortcutChosen, false);
});

test("the system-wide default is the same chord as the in-app one", () => {
  assert.equal(DEFAULT_SYSTEM_SHORTCUT, DEFAULT_IN_APP_SHORTCUT);
  assert.deepEqual(validateSystemShortcut(DEFAULT_IN_APP_SHORTCUT), { ok: true, shortcut: "Mod+D" });
});

test("a system shortcut needs Command, Control or Option and is never macOS's or an everyday Command chord", () => {
  assert.deepEqual(validateSystemShortcut("Alt+Ctrl+Space"), { ok: true, shortcut: "Ctrl+Alt+Space" });
  assert.deepEqual(validateSystemShortcut("Shift+Alt+D"), { ok: true, shortcut: "Alt+Shift+D" });
  assert.deepEqual(validateSystemShortcut("Mod+D"), { ok: true, shortcut: "Mod+D" });
  assert.deepEqual(validateSystemShortcut("Shift+Mod+K"), { ok: true, shortcut: "Shift+Mod+K" });
  assert.deepEqual(validateSystemShortcut("Shift+K"), { ok: false, reason: "needsControlOrOption" });
  assert.deepEqual(validateSystemShortcut("K"), { ok: false, reason: "needsControlOrOption" });
  assert.deepEqual(validateSystemShortcut("Ctrl+Space"), { ok: false, reason: "reserved" });
  assert.deepEqual(validateSystemShortcut("Alt+Mod+Space"), { ok: false, reason: "reserved" });
  for (const everyday of ["Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Mod+Q", "Mod+W", "Mod+S", "Mod+Space", "Alt+Mod+D"]) {
    assert.deepEqual(validateSystemShortcut(everyday), { ok: false, reason: "reserved" }, everyday);
  }
  assert.deepEqual(validateSystemShortcut("Ctrl+Alt+Nope"), { ok: false, reason: "invalid" });
  assert.deepEqual(validateSystemShortcut("Ctrl+Ctrl+A"), { ok: false, reason: "invalid" });
});

test("the renderer and the helper share the Command+D default, and every clash is worded", () => {
  const renderer = readFileSync(new URL("../src/lib/system-dictation.ts", import.meta.url), "utf8");
  assert.match(renderer, /export const DEFAULT_SYSTEM_SHORTCUT = "Mod\+D";/);
  const swift = readFileSync(new URL("../native/DictationCore/Sources/DictationCore/Hotkey.swift", import.meta.url), "utf8");
  assert.match(swift, /defaultChord = HotkeySpec\(kind: \.chord, keyCode: 2, modifiers: \[\.command\]\)/);
  const en = JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8"));
  for (const app of knownConflicts("Mod+D")) assert.ok(en[`dictation.shortcut.conflict.${app.action}`], app.action);
});

test("Command+D's clashes with other apps' menus are listed, with bundle ids", () => {
  const conflicts = knownConflicts("Mod+D");
  assert.ok(conflicts.some((app) => app.bundleId === "com.apple.Safari" && app.action === "bookmark"));
  assert.ok(conflicts.some((app) => app.bundleId === "com.google.Chrome" && app.action === "bookmark"));
  assert.ok(conflicts.some((app) => app.bundleId === "com.apple.finder" && app.action === "duplicate"));
  assert.deepEqual(knownConflicts("Ctrl+Alt+Space"), []);
  assert.deepEqual(knownConflicts(undefined), []);
});

test("the old default moves to Command+D unless the person chose it", () => {
  assert.equal(normalizeSettings({ shortcut: "Ctrl+Alt+Space" }).shortcut, "Mod+D");
  const chosen = normalizeSettings({ shortcut: "Ctrl+Alt+Space", shortcutChosen: true });
  assert.equal(chosen.shortcut, "Ctrl+Alt+Space");
  assert.equal(chosen.shortcutChosen, true);
  assert.equal(normalizeSettings({ shortcut: "Ctrl+Alt+K" }).shortcut, "Ctrl+Alt+K");
  const picked = applySettingsPatch(normalizeSettings({}), { shortcut: "Ctrl+Alt+Space" });
  assert.equal(picked.shortcutChosen, true);
  assert.equal(normalizeSettings(JSON.parse(JSON.stringify(picked))).shortcut, "Ctrl+Alt+Space");
  assert.equal(applySettingsPatch(picked, { shortcut: "Mod+D" }).shortcutChosen, false);
});

test("hold Right Option is its own trigger", () => {
  const settings = applySettingsPatch(normalizeSettings({}), { trigger: "rightOption" });
  assert.deepEqual(hotkeySpec(settings), { kind: "rightOption", modifiers: [] });
});

test("patches are checked; a refused shortcut says why", () => {
  const base = normalizeSettings({});
  const next = applySettingsPatch(base, { enabled: true, engine: "parakeet", autoCorrect: false, shortcut: "Ctrl+Alt+F5" });
  assert.equal(next.enabled, true);
  assert.equal(next.engine, "parakeet");
  assert.equal(next.autoCorrect, false);
  assert.deepEqual(hotkeySpec(next), { kind: "chord", keyCode: 96, modifiers: ["control", "option"] });
  assert.throws(() => applySettingsPatch(base, { shortcut: "Mod+C" }), (error) => error.code === "reserved");
  assert.throws(() => applySettingsPatch(base, { enabled: "yes" }), /true or false/);
  assert.throws(() => applySettingsPatch(base, { engine: "cloud" }), /Unknown speech engine/);
  assert.throws(() => applySettingsPatch(base, { volume: 3 }), /Unknown dictation setting/);
});

test("apps are switched off and on by bundle id; recent apps stay unique and bounded", () => {
  let settings = applySettingsPatch(normalizeSettings({}), { appEnabled: { bundleId: "com.tinyspeck.slackmacgap", enabled: false } });
  assert.deepEqual(settings.disabledApps, ["com.tinyspeck.slackmacgap"]);
  settings = applySettingsPatch(settings, { appEnabled: { bundleId: "com.tinyspeck.slackmacgap", enabled: true } });
  assert.deepEqual(settings.disabledApps, []);
  assert.throws(() => applySettingsPatch(settings, { appEnabled: { bundleId: "../evil", enabled: false } }));
  for (let i = 0; i < 30; i += 1) settings = rememberApp(settings, { bundleId: `com.example.app${i}`, name: `App ${i}` });
  settings = rememberApp(settings, { bundleId: "com.example.app5", name: "App 5" });
  assert.equal(settings.recentApps.length, 24);
  assert.equal(settings.recentApps[0].bundleId, "com.example.app5");
  assert.equal(settings.recentApps.filter((a) => a.bundleId === "com.example.app5").length, 1);
});

test("saved junk is normalized, never trusted", () => {
  const settings = normalizeSettings({ enabled: "yes", trigger: "fn", shortcut: "Mod+Space", engine: "cloud", vocabulary: ["Chibitek", "x", "Chibitek", 3], extra: true });
  assert.equal(settings.enabled, false);
  assert.equal(settings.trigger, "chord");
  assert.equal(settings.shortcut, "Mod+D");
  assert.equal(settings.engine, "auto");
  assert.deepEqual(settings.vocabulary, ["Chibitek"]);
  assert.equal("extra" in settings, false);
});

test("the helper's config carries HIPAA and only known HUD strings", () => {
  const settings = applySettingsPatch(normalizeSettings({}), { enabled: true, vocabulary: ["Mochii"] });
  const config = helperConfig(settings, { hipaa: true, strings: { listening: "Escuchando…", evil: "x", cancelled: "" } });
  assert.equal(config.hipaa, true);
  assert.deepEqual(config.strings, { listening: "Escuchando…" });
  assert.deepEqual(config.vocabulary, ["Mochii"]);
  assert.deepEqual(cleanHudStrings({ listening: "x".repeat(301) }), {});
});

test("support: macOS 14+ on Apple silicon with the helper in the build", () => {
  assert.equal(supportReason({ platform: "darwin", darwinRelease: "25.1.0", arch: "arm64", helperPresent: true }), "ok");
  assert.equal(supportReason({ platform: "darwin", darwinRelease: "23.0.0", arch: "arm64", helperPresent: true }), "ok");
  assert.equal(supportReason({ platform: "darwin", darwinRelease: "22.6.0", arch: "arm64", helperPresent: true }), "os-too-old");
  assert.equal(supportReason({ platform: "darwin", darwinRelease: "25.1.0", arch: "x64", helperPresent: true }), "intel");
  assert.equal(supportReason({ platform: "darwin", darwinRelease: "25.1.0", arch: "arm64", helperPresent: false }), "not-built");
  // Windows is supported since electron/dictation-win.mjs; Linux is not.
  assert.equal(supportReason({ platform: "linux", darwinRelease: "10", arch: "x64", helperPresent: false }), "platform");
});

test("Windows: Ctrl+D default, Windows' own chords refused, every Windows clash worded", () => {
  const settings = normalizeSettings({ trigger: "rightOption", engine: "parakeet", shortcut: "Ctrl+Alt+Space" }, "win32");
  // the old macOS default migrates; Windows pins the chord trigger and its own engine
  assert.equal(settings.shortcut, "Mod+D");
  assert.equal(settings.trigger, "chord");
  assert.equal(settings.engine, "auto");
  assert.deepEqual(validateSystemShortcut("Mod+C", "win32"), { ok: false, reason: "reserved" });
  assert.deepEqual(validateSystemShortcut("Alt+F4", "win32"), { ok: false, reason: "reserved" });
  assert.deepEqual(validateSystemShortcut("Alt+Mod+D", "win32"), { ok: false, reason: "altGr" });
  assert.deepEqual(validateSystemShortcut("Shift+Mod+D", "win32"), { ok: true, shortcut: "Shift+Mod+D" });
  assert.throws(() => applySettingsPatch(settings, { trigger: "rightOption" }, "win32"));
  assert.equal(supportReason({ platform: "win32", windowsRelease: "10.0.26100", helperPresent: true }), "ok");
  assert.equal(supportReason({ platform: "win32", windowsRelease: "10.0.26100", helperPresent: false }), "not-built");
  const en = JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8"));
  for (const app of knownConflicts("Mod+D", "win32")) assert.ok(en[`dictation.shortcut.conflict.${app.action}`], app.action);
  assert.ok(en["dictation.shortcut.altGr"]);
});

test("iPhone and iPad bind the same chord in the app: Command+D", () => {
  const swift = readFileSync(new URL("../ios/Sources/CompanionCore/QuickDictation.swift", import.meta.url), "utf8");
  assert.match(swift, new RegExp(`desktopShortcutToken = "${DEFAULT_SYSTEM_SHORTCUT.replace("+", "\\+")}"`));
  assert.match(swift, /shortcutKey: Character = "d"/);
  assert.match(swift, /shortcutModifier = "command"/);
});
