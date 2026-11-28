// System-wide dictation (Settings > General > Dictation, docs/chibitek/dictation.md):
// the renderer's pure helpers. Electron main validates every change again
// (electron/dictation-settings.mjs); this only records a shortcut, formats
// it, and words the status.
//
// Shortcut tokens are the in-app dictation shortcut's format
// (src/lib/dictation-shortcut.ts): on macOS "Mod" is Command, "Ctrl"
// Control, "Alt" Option. The system-wide default is Command+D, the same
// chord as the in-app one: once the helper holds it, it dictates everywhere.
// On Windows (electron/dictation-win.mjs) "Mod" is Ctrl, so the same default
// reads Ctrl+D; every helper below takes the platform from the state main
// sends (`platform`), defaulting to macOS for older main processes.
import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import { DEFAULT_DICTATION_SHORTCUT, dictationShortcut, formatShortcut as formatInAppShortcut, shortcutFromEvent as inAppShortcutFromEvent } from "@/lib/dictation-shortcut";

export const DEFAULT_SYSTEM_SHORTCUT = "Mod+D";

/** The composer's own dictation shortcut (src/lib/dictation-shortcut.ts). */
export function inAppShortcut(read: () => string = dictationShortcut): string {
  try {
    return read() || DEFAULT_DICTATION_SHORTCUT;
  } catch {
    return DEFAULT_DICTATION_SHORTCUT;
  }
}

type KeyEventLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

export type DictationPlatform = "darwin" | "win32";

/** The platform a dictation state is about: Windows only when main says so. */
export function dictationPlatform(state: Pick<DesktopDictationState, "platform"> | null | undefined): DictationPlatform {
  return state?.platform === "win32" ? "win32" : "darwin";
}

/** The chord a key press spells, or null for a lone modifier (and, on
 * Windows, for anything with the Windows key). */
export function shortcutFromEvent(event: KeyEventLike, platform: DictationPlatform = "darwin"): string | null {
  return inAppShortcutFromEvent(event, platform !== "win32");
}

/** "Mod+D" → "⌘D" on macOS, "Ctrl+D" on Windows, the way each OS writes it. */
export function formatShortcut(shortcut: string, platform: DictationPlatform = "darwin"): string {
  return formatInAppShortcut(shortcut, platform !== "win32");
}

/** Why main refused a shortcut: the reason code it puts in the message. */
export function shortcutRefusalKey(message: string, platform: DictationPlatform = "darwin"): LocaleKey {
  const reason = /\((\w+)\)/.exec(message)?.[1];
  switch (reason) {
    case "needsControlOrOption": return "dictation.shortcut.needsControlOrOption";
    case "reserved": return platform === "win32" ? "dictation.shortcut.reservedWindows" : "dictation.shortcut.reserved";
    case "altGr": return "dictation.shortcut.altGr";
    default: return "dictation.shortcut.invalid";
  }
}

/** The HUD's lines in the active language (DictationCore/HudText.swift ids). */
export const HUD_IDS = [
  "listening", "listeningHipaa", "transcribing", "correcting", "cancelled", "tooShort", "nothingHeard", "busy",
  "micDenied", "accessibilityDenied", "inputMonitoringDenied", "secureField", "appDisabled", "engineDownload",
  "engineDownloading", "engineUnsupported", "engineFailed", "pasteFailed", "correctSkipped", "pausedOtherApp", "pausedHeldText", "undone",
] as const;

export function hudStrings(): Record<string, string> {
  return Object.fromEntries(HUD_IDS.map((id) => [id, t(`dictation.hud.${id}` as LocaleKey)]));
}

/** Send the HUD lines to the helper (on start and on a language change). */
export function syncDictationStrings(): void {
  void window.ogb?.dictation?.setStrings(hudStrings()).catch(() => {});
}

export type DictationTone = "ok" | "busy" | "warn" | "off";

/** One line that says where dictation stands, most important problem first. */
export function dictationStatus(state: DesktopDictationState): { key: LocaleKey; tone: DictationTone; params?: Record<string, string | number> } {
  const platform = dictationPlatform(state);
  if (state.support !== "ok") return { key: (platform === "win32" && state.support === "not-built" ? "dictation.support.windowsNotBuilt" : `dictation.support.${state.support}`) as LocaleKey, tone: "off" };
  const settings = state.settings;
  if (!settings?.enabled) return { key: "dictation.status.off", tone: "off" };
  if (!state.connected || !state.status) return { key: "dictation.status.starting", tone: "busy" };
  const { permissions, engine, hotkey } = state.status;
  if (platform === "win32") {
    // Windows asks only about the microphone, and only when it is blocked.
    if (permissions.microphone === "denied") return { key: "dictation.status.needsMicrophoneWindows", tone: "warn" };
    if (hotkey.error === "taken") return { key: "dictation.status.shortcutTakenWindows", tone: "warn" };
    if (hotkey.error) return { key: "dictation.status.shortcutFailed", tone: "warn" };
    if (engine.unsupported) return { key: "dictation.status.windowsSpeechMissing", tone: "warn" };
    if (hotkey.passThrough && state.status.phase !== "recording") return { key: "dictation.status.passThrough", tone: "off", params: { shortcut: formatShortcut(settings.shortcut, platform) } };
    if (state.status.phase === "recording") return { key: "dictation.status.listening", tone: "ok" };
    return { key: "dictation.status.readyWindows", tone: "ok", params: { shortcut: formatShortcut(settings.shortcut, platform) } };
  }
  if (permissions.microphone !== "granted") return { key: "dictation.status.needsMicrophone", tone: "warn" };
  if (permissions.accessibility !== "granted") return { key: "dictation.status.needsAccessibility", tone: "warn" };
  if (settings.trigger === "rightOption" && permissions.inputMonitoring !== "granted") return { key: "dictation.status.needsInputMonitoring", tone: "warn" };
  if (hotkey.error === "taken") return { key: "dictation.status.shortcutTaken", tone: "warn" };
  if (hotkey.error) return { key: "dictation.status.shortcutFailed", tone: "warn" };
  if (hotkey.passThrough && state.status.phase !== "recording") return { key: "dictation.status.passThrough", tone: "off", params: { shortcut: formatShortcut(settings.shortcut) } };
  if (engine.downloading) return { key: "dictation.status.downloading", tone: "busy", params: { percent: Math.round(engine.downloading.fraction * 100) } };
  if (engine.unsupported) return { key: "dictation.status.engineUnsupported", tone: "warn" };
  if (engine.needsDownload) return { key: "dictation.status.needsDownload", tone: "warn" };
  if (state.status.phase === "recording") return { key: "dictation.status.listening", tone: "ok" };
  if (settings.trigger === "rightOption") return { key: "dictation.status.readyHold", tone: "ok" };
  return { key: "dictation.status.ready", tone: "ok", params: { shortcut: formatShortcut(settings.shortcut) } };
}

const ERROR_CODES = [
  "microphone-denied", "microphone-failed", "accessibility-denied", "paste-failed", "secure-field", "app-disabled",
  "engine-failed", "engine-missing", "engine-unsupported", "engine-downloading", "download-failed", "held-on-clipboard",
] as const;

/** The helper's last error code as a plain sentence key. */
export function dictationErrorKey(code: string): LocaleKey {
  return (ERROR_CODES as readonly string[]).includes(code) ? (`dictation.error.${code}` as LocaleKey) : "dictation.error.unknown";
}

export type DictationConflict = NonNullable<DesktopDictationState["conflicts"]>[number];

/** What the chord does in a clashing app, as a locale key. */
export function conflictActionKey(action: DictationConflict["action"]): LocaleKey {
  return `dictation.shortcut.conflict.${action}` as LocaleKey;
}
