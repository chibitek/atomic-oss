// Atomic Dictation's settings and the pure rules around them (no Electron, no
// I/O), so electron/dictation-settings.node-test.mjs covers them directly.
// The runtime half is electron/dictation.mjs; the helper is
// native/AtomicDictation; docs/chibitek/dictation.md is the overview.
//
// Shortcuts use the in-app dictation shortcut's token format
// (src/lib/dictation-shortcut.ts): modifiers
// first, then a key token. On macOS "Mod" is Command, "Ctrl" Control, "Alt"
// Option. The system-wide default is Mod+D, Command+D (Erick, 2026-10-07),
// the same chord as dictating in Atomic's own message box: once the helper
// holds it, it starts dictation everywhere, Atomic included, and the in-app
// handler is the fallback while the helper is off. The earlier default was
// Ctrl+Alt+Space; a saved copy of it that the person never chose moves to
// the new default (migrateShortcut).
//
// Conflicts: a chord macOS itself owns is refused (RESERVED). A chord another
// app registered system-wide fails to register and shows as "shortcutTaken"
// in Settings. A chord an app only uses in its own menus (Cmd+D is Bookmark
// in browsers, Duplicate in Finder) registers fine and wins over that menu,
// so Settings lists those clashes (knownConflicts) and offers to let the
// chord through in those apps (disabledApps, DictationCore
// HotkeyPassThrough), or a different shortcut.
//
// Windows (electron/dictation-win.mjs, docs/chibitek/dictation.md "Windows"):
// the same file and the same token format. "Mod" is Ctrl there and the
// "Ctrl" token is not used (src/lib/dictation-shortcut.ts), so the default
// Mod+D is Ctrl+D, the in-app chord. Windows' own chords and the everyday
// Ctrl chords are refused (WIN_RESERVED); a chord another app registered
// fails RegisterHotKey and shows as "shortcutTaken"; apps that use Ctrl+D in
// their own menus are listed (WIN_KNOWN_CONFLICTS, keyed by the lower-case
// .exe name) with a switch that lets the chord through while they are in
// front. The Windows key never records (Windows owns almost every Win chord).

export const DEFAULT_SYSTEM_SHORTCUT = "Mod+D";
export const PREVIOUS_SYSTEM_SHORTCUT = "Ctrl+Alt+Space";
export const DEFAULT_IN_APP_SHORTCUT = "Mod+D";
export const TRIGGERS = ["chord", "rightOption"];
export const ENGINES = ["auto", "apple", "parakeet"];
export const MAX_VOCABULARY = 200;
export const MAX_RECENT_APPS = 24;

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: false,
  trigger: "chord",
  shortcut: DEFAULT_SYSTEM_SHORTCUT,
  /** True once the person picked a shortcut themselves (never migrated). */
  shortcutChosen: false,
  engine: "auto",
  autoCorrect: true,
  useSubscriptions: false,
  disabledApps: Object.freeze([]),
  recentApps: Object.freeze([]),
  vocabulary: Object.freeze([]),
});

const MODIFIERS = ["Ctrl", "Alt", "Shift", "Mod"];
const HELPER_MODIFIER = { Ctrl: "control", Alt: "option", Shift: "shift", Mod: "command" };

/** Key token → macOS virtual key code (Carbon kVK_*). */
export const MAC_KEY_CODES = Object.freeze({
  A: 0, S: 1, D: 2, F: 3, H: 4, G: 5, Z: 6, X: 7, C: 8, V: 9, B: 11, Q: 12, W: 13, E: 14, R: 15, Y: 16, T: 17,
  1: 18, 2: 19, 3: 20, 4: 21, 6: 22, 5: 23, "=": 24, 9: 25, 7: 26, "-": 27, 8: 28, 0: 29, "]": 30, O: 31, U: 32,
  "[": 33, I: 34, P: 35, L: 37, J: 38, "'": 39, K: 40, ";": 41, "\\": 42, ",": 43, "/": 44, N: 45, M: 46, ".": 47,
  "`": 50, Space: 49,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111,
});

/** macOS's own system-wide shortcuts, and the Command chords every app
 * needs (copy, paste, undo, quit, switch apps): a chord here would break the
 * Mac, so it is refused. */
const RESERVED = new Set([
  "Ctrl+Space", "Ctrl+Mod+Space", "Alt+Mod+Space", "Mod+Space", "Ctrl+Mod+Q", "Ctrl+Mod+F",
  "Shift+Mod+3", "Shift+Mod+4", "Shift+Mod+5", "Ctrl+Shift+Mod+3", "Ctrl+Shift+Mod+4", "Alt+Mod+Escape",
  "Mod+A", "Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Shift+Mod+Z", "Mod+Q", "Mod+W", "Mod+H", "Alt+Mod+H", "Mod+M",
  "Mod+N", "Mod+O", "Mod+P", "Mod+S", "Shift+Mod+S", "Mod+T", "Mod+F", "Mod+,", "Mod+`", "Mod+.",
  "Alt+Mod+D", "Ctrl+Mod+D",
]);

/** Apps known to use a chord in their own menus, so the person knows what a
 * system-wide chord takes over there. Bundle ids let Settings offer to let
 * the chord through in that app. */
const KNOWN_CONFLICTS = Object.freeze({
  "Mod+D": Object.freeze([
    { bundleId: "com.apple.Safari", name: "Safari", action: "bookmark" },
    { bundleId: "com.google.Chrome", name: "Google Chrome", action: "bookmark" },
    { bundleId: "org.mozilla.firefox", name: "Firefox", action: "bookmark" },
    { bundleId: "com.microsoft.edgemac", name: "Microsoft Edge", action: "bookmark" },
    { bundleId: "company.thebrowser.Browser", name: "Arc", action: "bookmark" },
    { bundleId: "com.apple.finder", name: "Finder", action: "duplicate" },
    { bundleId: "com.microsoft.Excel", name: "Microsoft Excel", action: "fillDown" },
    { bundleId: "com.apple.iWork.Numbers", name: "Numbers", action: "fillDown" },
    { bundleId: "com.microsoft.Word", name: "Microsoft Word", action: "font" },
    { bundleId: "com.figma.Desktop", name: "Figma", action: "duplicate" },
  ]),
});

/** Windows' own system-wide chords and the Ctrl chords every Windows app
 * needs. "Mod" is Ctrl on Windows. Alt+F4, Alt+Space (window menu), the
 * editing, file and find chords. Tab, Esc and Delete chords (Alt+Tab,
 * Ctrl+Esc, Ctrl+Alt+Delete) cannot be recorded at all: those keys are not
 * shortcut keys here. Entries are in canonical order (Ctrl, Alt, Shift, Mod). */
const WIN_RESERVED = new Set([
  "Alt+F4", "Alt+Space", "Alt+Shift+Space",
  "Mod+A", "Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Mod+Y", "Shift+Mod+Z", "Shift+Mod+V",
  "Mod+N", "Mod+O", "Mod+P", "Mod+S", "Shift+Mod+S", "Mod+W", "Mod+F", "Mod+H", "Mod+T", "Mod+R", "Mod+F4",
  "Mod+Space", "Shift+Mod+Space",
]);

/** Windows apps that use Ctrl+D in their own menus or editors, keyed by the
 * lower-case process image name (the Windows "bundle id" in this file). */
const WIN_KNOWN_CONFLICTS = Object.freeze({
  "Mod+D": Object.freeze([
    { bundleId: "explorer.exe", name: "File Explorer", action: "delete" },
    { bundleId: "outlook.exe", name: "Microsoft Outlook", action: "delete" },
    { bundleId: "chrome.exe", name: "Google Chrome", action: "bookmark" },
    { bundleId: "msedge.exe", name: "Microsoft Edge", action: "bookmark" },
    { bundleId: "firefox.exe", name: "Firefox", action: "bookmark" },
    { bundleId: "brave.exe", name: "Brave", action: "bookmark" },
    { bundleId: "excel.exe", name: "Microsoft Excel", action: "fillDown" },
    { bundleId: "winword.exe", name: "Microsoft Word", action: "font" },
    { bundleId: "powerpnt.exe", name: "Microsoft PowerPoint", action: "duplicate" },
    { bundleId: "figma.exe", name: "Figma", action: "duplicate" },
    { bundleId: "code.exe", name: "Visual Studio Code", action: "nextMatch" },
    { bundleId: "windowsterminal.exe", name: "Windows Terminal", action: "endOfInput" },
  ]),
});

const isWindows = (platform) => platform === "win32";

/** What a system-wide chord takes over in other apps' menus. */
export function knownConflicts(shortcut, platform = "darwin") {
  const table = isWindows(platform) ? WIN_KNOWN_CONFLICTS : KNOWN_CONFLICTS;
  return table[normalizeShortcut(shortcut ?? "") ?? ""] ?? [];
}

export function parseShortcut(shortcut) {
  if (typeof shortcut !== "string" || shortcut.length > 40) return null;
  const parts = shortcut.split("+");
  const key = parts.pop();
  if (!key || !Object.hasOwn(MAC_KEY_CODES, key)) return null;
  const modifiers = new Set();
  for (const part of parts) {
    if (!MODIFIERS.includes(part) || modifiers.has(part)) return null;
    modifiers.add(part);
  }
  return { modifiers, key };
}

export function normalizeShortcut(shortcut) {
  const parsed = parseShortcut(shortcut);
  return parsed ? [...MODIFIERS.filter((m) => parsed.modifiers.has(m)), parsed.key].join("+") : null;
}

/**
 * Can this chord be the system-wide dictation shortcut? It must hold
 * Command, Control or Option (Shift alone types text) and must not be one of
 * macOS's own or an everyday Command chord. It may equal the in-app shortcut:
 * both start dictation. (`needsControlOrOption` is the historic name of the
 * "needs a modifier" reason; settings files and locales already carry it.)
 * On Windows (platform "win32") the rules are Windows': see WIN_RESERVED and
 * the AltGr rule below.
 * @returns {{ ok: true, shortcut: string } | { ok: false, reason: "invalid" | "needsControlOrOption" | "reserved" | "altGr" }}
 */
export function validateSystemShortcut(shortcut, platform = "darwin") {
  const parsed = parseShortcut(shortcut);
  if (!parsed) return { ok: false, reason: "invalid" };
  const canonical = normalizeShortcut(shortcut);
  if (isWindows(platform)) {
    // "Ctrl" is the macOS Control token; on Windows Ctrl is spelled "Mod".
    if (parsed.modifiers.has("Ctrl")) return { ok: false, reason: "invalid" };
    if (!parsed.modifiers.has("Alt") && !parsed.modifiers.has("Mod")) return { ok: false, reason: "needsControlOrOption" };
    if (WIN_RESERVED.has(canonical)) return { ok: false, reason: "reserved" };
    // Ctrl+Alt is AltGr on most non-US layouts: Ctrl+Alt+E types the euro
    // sign in German, so holding it system-wide would eat a character.
    // Function keys and Space have no AltGr character.
    if (parsed.modifiers.has("Mod") && parsed.modifiers.has("Alt") && !/^F\d+$/.test(parsed.key) && parsed.key !== "Space") {
      return { ok: false, reason: "altGr" };
    }
    return { ok: true, shortcut: canonical };
  }
  if (!parsed.modifiers.has("Ctrl") && !parsed.modifiers.has("Alt") && !parsed.modifiers.has("Mod")) {
    return { ok: false, reason: "needsControlOrOption" };
  }
  if (RESERVED.has(canonical)) return { ok: false, reason: "reserved" };
  return { ok: true, shortcut: canonical };
}

/** A saved shortcut that is still the old default the person never picked
 * moves to the new default; a chosen one is kept. */
export function migrateShortcut(value) {
  if (value?.shortcutChosen === true) return value.shortcut;
  return normalizeShortcut(value?.shortcut ?? "") === PREVIOUS_SYSTEM_SHORTCUT ? DEFAULT_SYSTEM_SHORTCUT : value?.shortcut;
}

/** The helper's hotkey spec (DictationCore/Hotkey.swift). */
export function hotkeySpec(settings) {
  if (settings.trigger === "rightOption") return { kind: "rightOption", modifiers: [] };
  const parsed = parseShortcut(settings.shortcut) ?? parseShortcut(DEFAULT_SYSTEM_SHORTCUT);
  return {
    kind: "chord",
    keyCode: MAC_KEY_CODES[parsed.key],
    modifiers: MODIFIERS.filter((m) => parsed.modifiers.has(m)).map((m) => HELPER_MODIFIER[m]),
  };
}

const BUNDLE_ID = /^[A-Za-z0-9][A-Za-z0-9.-]{0,199}$/;

function cleanList(value, max, keep) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (out.length >= max) break;
    const kept = keep(item);
    if (kept !== null && !out.some((existing) => JSON.stringify(existing) === JSON.stringify(kept))) out.push(kept);
  }
  return out;
}

const cleanWord = (word) => {
  if (typeof word !== "string") return null;
  const trimmed = word.trim().replace(/\s+/g, " ");
  return trimmed.length >= 2 && trimmed.length <= 60 ? trimmed : null;
};

const cleanApp = (entry) => {
  if (!entry || typeof entry !== "object" || typeof entry.bundleId !== "string" || !BUNDLE_ID.test(entry.bundleId)) return null;
  const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim().slice(0, 80) : entry.bundleId;
  return { bundleId: entry.bundleId, name };
};

/** Whatever was saved, made safe: unknown keys dropped, bad values defaulted.
 * On Windows the only trigger is a chord and the only engine is Windows'
 * own on-device recognizer, so both are pinned there. */
export function normalizeSettings(raw, platform = "darwin") {
  const value = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const shortcut = validateSystemShortcut(migrateShortcut(value), platform);
  const windows = isWindows(platform);
  return {
    enabled: value.enabled === true,
    trigger: !windows && TRIGGERS.includes(value.trigger) ? value.trigger : DEFAULT_SETTINGS.trigger,
    shortcut: shortcut.ok ? shortcut.shortcut : DEFAULT_SYSTEM_SHORTCUT,
    shortcutChosen: shortcut.ok && value.shortcutChosen === true,
    engine: !windows && ENGINES.includes(value.engine) ? value.engine : DEFAULT_SETTINGS.engine,
    autoCorrect: value.autoCorrect !== false,
    useSubscriptions: value.useSubscriptions === true,
    disabledApps: cleanList(value.disabledApps, 500, (id) => (typeof id === "string" && BUNDLE_ID.test(id) ? id : null)),
    recentApps: cleanList(value.recentApps, MAX_RECENT_APPS, cleanApp),
    vocabulary: cleanList(value.vocabulary, MAX_VOCABULARY, cleanWord),
  };
}

/**
 * Apply a change from Settings. Throws a plain sentence for a value Settings
 * should never send; a refused shortcut carries its reason in `code`.
 */
export function applySettingsPatch(current, patch, platform = "darwin") {
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) throw new Error("Send the settings to change.");
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    switch (key) {
      case "enabled":
      case "autoCorrect":
      case "useSubscriptions":
        if (typeof value !== "boolean") throw new Error(`${key} must be true or false.`);
        next[key] = value;
        break;
      case "trigger":
        if (!TRIGGERS.includes(value) || (isWindows(platform) && value !== "chord")) throw new Error("Unknown dictation trigger.");
        next.trigger = value;
        break;
      case "engine":
        if (!ENGINES.includes(value) || (isWindows(platform) && value !== "auto")) throw new Error("Unknown speech engine.");
        next.engine = value;
        break;
      case "shortcut": {
        const check = validateSystemShortcut(value, platform);
        if (!check.ok) throw Object.assign(new Error(`That shortcut can't be used (${check.reason}).`), { code: check.reason });
        next.shortcut = check.shortcut;
        next.shortcutChosen = check.shortcut !== DEFAULT_SYSTEM_SHORTCUT;
        break;
      }
      case "appEnabled": {
        if (!value || typeof value.bundleId !== "string" || !BUNDLE_ID.test(value.bundleId) || typeof value.enabled !== "boolean") {
          throw new Error("Send { bundleId, enabled } for an app.");
        }
        const rest = next.disabledApps.filter((id) => id !== value.bundleId);
        next.disabledApps = value.enabled ? rest : [...rest, value.bundleId];
        break;
      }
      case "vocabulary":
        if (!Array.isArray(value)) throw new Error("vocabulary must be a list of words.");
        next.vocabulary = cleanList(value, MAX_VOCABULARY, cleanWord);
        break;
      default:
        throw new Error(`Unknown dictation setting: ${key}`);
    }
  }
  return normalizeSettings(next, platform);
}

/** Remember the app a take went into, newest first. */
export function rememberApp(settings, app) {
  const entry = cleanApp(app);
  if (!entry) return settings;
  return { ...settings, recentApps: [entry, ...settings.recentApps.filter((a) => a.bundleId !== entry.bundleId)].slice(0, MAX_RECENT_APPS) };
}

/** HUD strings: only the helper's known ids, plain text, bounded. */
export const HUD_STRING_IDS = Object.freeze([
  "listening", "listeningHipaa", "transcribing", "correcting", "cancelled", "tooShort", "nothingHeard", "busy",
  "micDenied", "accessibilityDenied", "inputMonitoringDenied", "secureField", "appDisabled", "engineDownload",
  "engineDownloading", "engineUnsupported", "engineFailed", "pasteFailed", "correctSkipped", "pausedOtherApp", "pausedHeldText", "undone",
]);

export function cleanHudStrings(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const id of HUD_STRING_IDS) {
    const value = raw[id];
    if (typeof value === "string" && value.trim() && value.length <= 300) out[id] = value;
  }
  return out;
}

/** What the helper is told (DictationCore/Bridge.swift HelperConfig). */
export function helperConfig(settings, { hipaa = false, strings = {}, locale = null } = {}) {
  return {
    enabled: settings.enabled,
    hotkey: hotkeySpec(settings),
    engine: settings.engine,
    autoCorrect: settings.autoCorrect,
    hipaa: hipaa === true,
    disabledApps: settings.disabledApps,
    vocabulary: settings.vocabulary,
    locale,
    cleanupBudgetMs: 2_500,
    strings: cleanHudStrings(strings),
  };
}

/**
 * Where this Mac stands for system-wide dictation: macOS 14 (Darwin 23) or
 * later on Apple silicon, with the helper in this build.
 * @returns {"ok" | "platform" | "os-too-old" | "intel" | "not-built"}
 */
export function supportReason({ platform, darwinRelease, windowsRelease, arch, helperPresent }) {
  if (isWindows(platform)) {
    // Windows 10 or later (os.release() "10.0.x"; Windows 11 is 10.0.22000+).
    if (Number.parseInt(String(windowsRelease ?? "").split(".")[0], 10) < 10) return "os-too-old";
    if (!helperPresent) return "not-built";
    return "ok";
  }
  if (platform !== "darwin") return "platform";
  if (Number.parseInt(String(darwinRelease).split(".")[0], 10) < 23) return "os-too-old";
  if (arch !== "arm64") return "intel";
  if (!helperPresent) return "not-built";
  return "ok";
}

/** Electron accelerator for a Windows chord ("Mod+Shift+D" → "Control+Shift+D"),
 * for globalShortcut, which calls RegisterHotKey. Null for a chord Windows
 * cannot hold. */
export function windowsAccelerator(shortcut) {
  const check = validateSystemShortcut(shortcut, "win32");
  if (!check.ok) return null;
  const parsed = parseShortcut(check.shortcut);
  const names = { Mod: "Control", Alt: "Alt", Shift: "Shift" };
  return [...["Mod", "Alt", "Shift"].filter((m) => parsed.modifiers.has(m)).map((m) => names[m]), parsed.key].join("+");
}

/** Windows Settings page for each permission Windows asks about. Windows has
 * no Accessibility or Input Monitoring switch: only the microphone. */
export const WINDOWS_PRIVACY_URLS = Object.freeze({
  microphone: "ms-settings:privacy-microphone",
  speech: "ms-settings:privacy-speech",
});

/** System Settings privacy panes for each permission. */
export const PRIVACY_PANES = Object.freeze({
  microphone: "Privacy_Microphone",
  accessibility: "Privacy_Accessibility",
  inputMonitoring: "Privacy_ListenEvent",
});
