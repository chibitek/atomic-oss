// The composer's dictation shortcut: ⌘D on macOS and Ctrl+D elsewhere by
// default, the same chord Claude and ChatGPT use. A renderer preference kept
// in this user's local storage, like the other per-device display choices.
//
// A shortcut is stored as "+"-joined tokens, modifiers first:
//   "Mod"   ⌘ on macOS, Ctrl on Windows/Linux
//   "Ctrl"  the Control key on macOS only (elsewhere it is "Mod")
//   "Alt"   ⌥ / Alt
//   "Shift" ⇧ / Shift
// then one key token from KEY_CODES ("D", "7", "F5", "Space", ".").
import { useSyncExternalStore } from "react";

import { isMacPlatform } from "./keyboard-shortcuts";

export const DICTATION_SHORTCUT_KEY = "omb-dictation-shortcut";
export const DEFAULT_DICTATION_SHORTCUT = "Mod+D";

type KeyEventLike = Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Mod"] as const;
type Modifier = (typeof MODIFIER_ORDER)[number];

// event.code → key token. Codes, not event.key: Option and Shift change the
// character (⌥D is "∂"), and a non-US layout must still match its physical key.
const KEY_CODES: Record<string, string> = {
  Space: "Space",
  Period: ".",
  Comma: ",",
  Semicolon: ";",
  Quote: "'",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  Slash: "/",
  Backslash: "\\",
  BracketLeft: "[",
  BracketRight: "]",
};
for (let i = 0; i < 26; i += 1) {
  const letter = String.fromCharCode(65 + i);
  KEY_CODES[`Key${letter}`] = letter;
}
for (let i = 0; i <= 9; i += 1) KEY_CODES[`Digit${i}`] = String(i);
for (let i = 1; i <= 12; i += 1) KEY_CODES[`F${i}`] = `F${i}`;
const KEY_TOKENS = new Set(Object.values(KEY_CODES));

interface ParsedShortcut {
  modifiers: Set<Modifier>;
  key: string;
}

function parse(shortcut: string): ParsedShortcut | null {
  const parts = shortcut.split("+");
  // "+" is not a key token, so the only "+" in a valid string is a separator.
  const key = parts.pop();
  if (!key || !KEY_TOKENS.has(key)) return null;
  const modifiers = new Set<Modifier>();
  for (const part of parts) {
    if (!(MODIFIER_ORDER as readonly string[]).includes(part) || modifiers.has(part as Modifier)) return null;
    modifiers.add(part as Modifier);
  }
  return { modifiers, key };
}

function serialize({ modifiers, key }: ParsedShortcut): string {
  return [...MODIFIER_ORDER.filter((m) => modifiers.has(m)), key].join("+");
}

/** Canonical form of a stored or typed shortcut, or null when it is not one. */
export function normalizeShortcut(shortcut: string): string | null {
  const parsed = parse(shortcut);
  return parsed ? serialize(parsed) : null;
}

/** The shortcut a key press spells, or null for a lone modifier or a key we
 * do not bind. The Windows key is the operating system's, so it never records. */
export function shortcutFromEvent(event: KeyEventLike, isMac: boolean = isMacPlatform()): string | null {
  const key = KEY_CODES[event.code];
  if (!key) return null;
  if (!isMac && event.metaKey) return null;
  const modifiers = new Set<Modifier>();
  if (isMac ? event.metaKey : event.ctrlKey) modifiers.add("Mod");
  if (isMac && event.ctrlKey) modifiers.add("Ctrl");
  if (event.altKey) modifiers.add("Alt");
  if (event.shiftKey) modifiers.add("Shift");
  return serialize({ modifiers, key });
}

export function matchesShortcut(event: KeyEventLike, shortcut: string, isMac: boolean = isMacPlatform()): boolean {
  const pressed = shortcutFromEvent(event, isMac);
  return pressed !== null && pressed === normalizeShortcut(shortcut);
}

/** Display keys, e.g. ["⌘", "D"] or ["Ctrl", "Shift", "D"]. */
export function shortcutKeys(shortcut: string, isMac: boolean = isMacPlatform()): string[] {
  const parsed = parse(shortcut);
  if (!parsed) return [];
  const names: Record<Modifier, string> = isMac
    ? { Ctrl: "⌃", Alt: "⌥", Shift: "⇧", Mod: "⌘" }
    : { Ctrl: "Ctrl", Alt: "Alt", Shift: "Shift", Mod: "Ctrl" };
  // macOS reads ⌃⌥⇧⌘; Windows reads Ctrl+Alt+Shift.
  const order: Modifier[] = isMac ? ["Ctrl", "Alt", "Shift", "Mod"] : ["Mod", "Ctrl", "Alt", "Shift"];
  return [...order.filter((m) => parsed.modifiers.has(m)).map((m) => names[m]), parsed.key];
}

export function formatShortcut(shortcut: string, isMac: boolean = isMacPlatform()): string {
  return shortcutKeys(shortcut, isMac).join(isMac ? "" : "+");
}

// Taken by the operating system, the Edit/View/Window menus, or text editing.
// Recording one of these would either never reach Atomic or break the thing
// people expect it to do.
const RESERVED_BOTH = [
  "Mod+A", "Mod+C", "Mod+V", "Mod+X", "Mod+Z", "Shift+Mod+Z", "Shift+Mod+V",
  "Mod+W", "Mod+Q", "Mod+R", "Shift+Mod+R", "Mod+M",
  "Mod+0", "Mod+=", "Shift+Mod+=", "Mod+-",
  "Mod+Space",
];
const RESERVED_MAC = [
  "Mod+H", "Alt+Mod+H", "Alt+Mod+I", "Ctrl+Mod+F", "Ctrl+Space", "Ctrl+Mod+Space",
  "Mod+`", "Mod+,", "Alt+Mod+Space",
  "Shift+Mod+3", "Shift+Mod+4", "Shift+Mod+5",
  // Cocoa text editing (Emacs keys) in every text field
  "Ctrl+A", "Ctrl+B", "Ctrl+D", "Ctrl+E", "Ctrl+F", "Ctrl+H", "Ctrl+K",
  "Ctrl+N", "Ctrl+O", "Ctrl+P", "Ctrl+T", "Ctrl+V", "Ctrl+Y",
];
const RESERVED_OTHER = ["Mod+Y", "Shift+Mod+I", "F11", "Alt+F4"];

// Atomic's own shortcuts (see SHORTCUT_GROUPS). Mapped to the catalog id so
// the message can name what the chord already does.
const APP_SHORTCUTS: Record<string, string> = {
  "Mod+K": "command-palette",
  "Mod+N": "new-bot",
  "Mod+F": "find-conversation",
  "Mod+/": "shortcuts-cheat-sheet",
  "Shift+Mod+[": "switch-bot",
  "Shift+Mod+]": "switch-bot",
};
for (let i = 1; i <= 9; i += 1) APP_SHORTCUTS[`Mod+${i}`] = "jump-bot";

export type ShortcutValidation =
  | { ok: true; shortcut: string }
  | { ok: false; reason: "invalid" | "needsModifier" | "reserved" }
  | { ok: false; reason: "conflict"; conflictId: string };

export function validateDictationShortcut(shortcut: string, isMac: boolean = isMacPlatform()): ShortcutValidation {
  const parsed = parse(shortcut);
  if (!parsed) return { ok: false, reason: "invalid" };
  const canonical = serialize(parsed);
  if (!isMac && parsed.modifiers.has("Ctrl")) return { ok: false, reason: "invalid" };
  const reserved = [...RESERVED_BOTH, ...(isMac ? RESERVED_MAC : RESERVED_OTHER)];
  if (reserved.includes(canonical)) return { ok: false, reason: "reserved" };
  // Without ⌘/Ctrl a chord types a character (⇧D, ⌥D) or opens a Windows
  // menu (Alt+F). Function keys are the exception: they type nothing.
  const typesText = !parsed.modifiers.has("Mod") && !parsed.modifiers.has("Ctrl");
  if (typesText && !/^F\d+$/.test(parsed.key)) return { ok: false, reason: "needsModifier" };
  const conflictId = APP_SHORTCUTS[canonical];
  if (conflictId) return { ok: false, reason: "conflict", conflictId };
  return { ok: true, shortcut: canonical };
}

// ── stored preference ────────────────────────────────────────────────────
// A session value survives blocked storage; another window's storage event
// supersedes it, so every Atomic window uses the same chord.
let sessionChoice: string | undefined;
const listeners = new Set<() => void>();

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

/** The saved shortcut, or the default when nothing valid is saved. A value
 * saved on another OS (or before a rule changed) falls back instead of
 * silently binding a chord this platform reserves. */
export function dictationShortcut(): string {
  if (sessionChoice !== undefined) return sessionChoice;
  let saved: string | null = null;
  try {
    saved = storage()?.getItem(DICTATION_SHORTCUT_KEY) ?? null;
  } catch {
    saved = null;
  }
  if (!saved) return DEFAULT_DICTATION_SHORTCUT;
  const check = validateDictationShortcut(saved);
  return check.ok ? check.shortcut : DEFAULT_DICTATION_SHORTCUT;
}

function notify() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  if (event.key !== DICTATION_SHORTCUT_KEY && event.key !== null) return;
  if (event.storageArea && event.storageArea !== storage()) return;
  sessionChoice = undefined;
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && typeof window !== "undefined") window.removeEventListener("storage", onStorage);
  };
}

/** Saves a shortcut that passed validation; returns the validation either way. */
export function setDictationShortcut(shortcut: string): ShortcutValidation {
  const check = validateDictationShortcut(shortcut);
  if (!check.ok) return check;
  sessionChoice = check.shortcut;
  try {
    if (check.shortcut === DEFAULT_DICTATION_SHORTCUT) storage()?.removeItem(DICTATION_SHORTCUT_KEY);
    else storage()?.setItem(DICTATION_SHORTCUT_KEY, check.shortcut);
  } catch {
    // The new chord still works for this session when storage refuses it.
  }
  notify();
  return check;
}

export function resetDictationShortcut(): void {
  setDictationShortcut(DEFAULT_DICTATION_SHORTCUT);
}

export function useDictationShortcut(): string {
  return useSyncExternalStore(subscribe, dictationShortcut, () => DEFAULT_DICTATION_SHORTCUT);
}

// ── routing the key press to a composer ──────────────────────────────────
// Several composers can be mounted (a chat and a side thread). The shortcut
// goes to the focused one; with none focused, to the one used most recently.
export interface DictationTarget {
  input: () => HTMLTextAreaElement | null;
  toggle: () => void;
}

const targets: DictationTarget[] = [];
let lastUsed: DictationTarget | null = null;

function usable(target: DictationTarget): HTMLTextAreaElement | null {
  const input = target.input();
  if (!input || !input.isConnected || input.disabled) return null;
  // display:none ancestors (a hidden tab) have no client rects
  if (typeof input.getClientRects === "function" && input.getClientRects().length === 0) return null;
  return input;
}

/** Picks the composer a dictation shortcut should drive, or null. */
export function dictationTargetFor(active: Element | null, candidates: readonly DictationTarget[] = targets): DictationTarget | null {
  const focused = candidates.find((target) => target.input() === active && usable(target));
  if (focused) return focused;
  if (lastUsed && candidates.includes(lastUsed) && usable(lastUsed)) return lastUsed;
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    if (usable(candidates[i])) return candidates[i];
  }
  return null;
}

/** Whether a key press should be treated as the dictation shortcut at all.
 * A modal dialog owns the keyboard, and a recorder control marks its own
 * presses handled with preventDefault. */
export function shouldHandleDictationKey(event: KeyboardEvent, shortcut: string, isMac: boolean = isMacPlatform()): boolean {
  if (event.defaultPrevented || event.isComposing || event.repeat) return false;
  if (!matchesShortcut(event, shortcut, isMac)) return false;
  const target = event.target;
  if (typeof Element !== "undefined" && target instanceof Element && target.closest("dialog, [role=dialog], [aria-modal=true]")) {
    return false;
  }
  return true;
}

function onKeyDown(event: KeyboardEvent) {
  if (!shouldHandleDictationKey(event, dictationShortcut())) return;
  const target = dictationTargetFor(document.activeElement);
  if (!target) return;
  event.preventDefault();
  lastUsed = target;
  target.toggle();
}

function onFocusIn(event: FocusEvent) {
  const hit = targets.find((target) => target.input() === event.target);
  if (hit) lastUsed = hit;
}

/** Registers a composer; the returned function unregisters it. */
export function registerDictationTarget(target: DictationTarget): () => void {
  targets.push(target);
  if (targets.length === 1 && typeof window !== "undefined") {
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("focusin", onFocusIn);
  }
  return () => {
    const index = targets.indexOf(target);
    if (index >= 0) targets.splice(index, 1);
    if (lastUsed === target) lastUsed = null;
    if (targets.length === 0 && typeof window !== "undefined") {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("focusin", onFocusIn);
    }
  };
}

/** Stop capture without cancelling recognition: the composer must keep its
 * transcript listener until speech:end delivers the final words. Older
 * desktop shells have no finish operation, so they retain cancel behavior. */
export async function finishComposerDictation(bridge: { speechFinish?: () => Promise<void> }, cancel: () => void): Promise<void> {
  if (!bridge.speechFinish) { cancel(); return; }
  try { await bridge.speechFinish(); } catch { cancel(); }
}
