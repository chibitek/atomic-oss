import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_DICTATION_SHORTCUT,
  DICTATION_SHORTCUT_KEY,
  dictationShortcut,
  dictationTargetFor,
  formatShortcut,
  matchesShortcut,
  registerDictationTarget,
  resetDictationShortcut,
  setDictationShortcut,
  shortcutFromEvent,
  shouldHandleDictationKey,
  validateDictationShortcut,
  type DictationTarget,
} from "./dictation-shortcut";

function press(code: string, mods: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>> = {}) {
  return { code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods };
}

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void values.set(key, value)),
    removeItem: vi.fn((key: string) => void values.delete(key)),
    clear: () => values.clear(),
  };
}

describe("dictation shortcut keys", () => {
  it("defaults to ⌘D on macOS and Ctrl+D elsewhere", () => {
    expect(DEFAULT_DICTATION_SHORTCUT).toBe("Mod+D");
    expect(matchesShortcut(press("KeyD", { metaKey: true }), "Mod+D", true)).toBe(true);
    expect(matchesShortcut(press("KeyD", { ctrlKey: true }), "Mod+D", false)).toBe(true);
    expect(formatShortcut("Mod+D", true)).toBe("⌘D");
    expect(formatShortcut("Mod+D", false)).toBe("Ctrl+D");
  });

  it("does not fire on near misses", () => {
    // ⌃D on a Mac is delete-forward in text fields, not ⌘D
    expect(matchesShortcut(press("KeyD", { ctrlKey: true }), "Mod+D", true)).toBe(false);
    expect(matchesShortcut(press("KeyD", { metaKey: true, shiftKey: true }), "Mod+D", true)).toBe(false);
    expect(matchesShortcut(press("KeyD"), "Mod+D", true)).toBe(false);
    expect(matchesShortcut(press("KeyE", { metaKey: true }), "Mod+D", true)).toBe(false);
  });

  it("matches physical keys, so ⌥ and layouts do not change the chord", () => {
    expect(shortcutFromEvent(press("KeyD", { metaKey: true, altKey: true }), true)).toBe("Alt+Mod+D");
    expect(matchesShortcut(press("KeyD", { metaKey: true, altKey: true }), "Mod+Alt+D", true)).toBe(true);
  });

  it("records nothing for a lone modifier or the Windows key", () => {
    expect(shortcutFromEvent(press("MetaLeft", { metaKey: true }), true)).toBeNull();
    expect(shortcutFromEvent(press("KeyD", { metaKey: true }), false)).toBeNull();
    expect(shortcutFromEvent(press("Enter", { metaKey: true }), true)).toBeNull();
  });

  it("formats multi-modifier chords in each platform's order", () => {
    expect(formatShortcut("Shift+Mod+Alt+D", true)).toBe("⌥⇧⌘D");
    expect(formatShortcut("Shift+Mod+Alt+D", false)).toBe("Ctrl+Alt+Shift+D");
  });
});

describe("validateDictationShortcut", () => {
  it("accepts the default and ordinary chords", () => {
    expect(validateDictationShortcut("Mod+D", true)).toEqual({ ok: true, shortcut: "Mod+D" });
    expect(validateDictationShortcut("Mod+Shift+D", false)).toEqual({ ok: true, shortcut: "Shift+Mod+D" });
    expect(validateDictationShortcut("F5", true)).toEqual({ ok: true, shortcut: "F5" });
  });

  it("refuses chords that would type a character", () => {
    expect(validateDictationShortcut("Shift+D", true)).toMatchObject({ ok: false, reason: "needsModifier" });
    expect(validateDictationShortcut("Alt+D", true)).toMatchObject({ ok: false, reason: "needsModifier" });
    expect(validateDictationShortcut("D", false)).toMatchObject({ ok: false, reason: "needsModifier" });
  });

  it("refuses system and editing shortcuts", () => {
    for (const shortcut of ["Mod+C", "Mod+V", "Mod+Z", "Mod+Q", "Mod+W", "Mod+Space"]) {
      expect(validateDictationShortcut(shortcut, true)).toMatchObject({ ok: false, reason: "reserved" });
    }
    expect(validateDictationShortcut("Mod+H", true)).toMatchObject({ ok: false, reason: "reserved" });
    expect(validateDictationShortcut("Ctrl+D", true)).toMatchObject({ ok: false, reason: "reserved" });
    expect(validateDictationShortcut("Mod+Y", false)).toMatchObject({ ok: false, reason: "reserved" });
    expect(validateDictationShortcut("Mod+H", false)).toEqual({ ok: true, shortcut: "Mod+H" });
  });

  it("refuses Atomic's own shortcuts and names them", () => {
    expect(validateDictationShortcut("Mod+K", true)).toEqual({ ok: false, reason: "conflict", conflictId: "command-palette" });
    expect(validateDictationShortcut("Mod+F", false)).toEqual({ ok: false, reason: "conflict", conflictId: "find-conversation" });
    expect(validateDictationShortcut("Mod+3", true)).toEqual({ ok: false, reason: "conflict", conflictId: "jump-bot" });
    expect(validateDictationShortcut("Mod+N", true)).toMatchObject({ reason: "conflict" });
  });

  it("refuses malformed values and a Mac-only Control chord on Windows", () => {
    expect(validateDictationShortcut("", true)).toMatchObject({ reason: "invalid" });
    expect(validateDictationShortcut("Mod+Mod+D", true)).toMatchObject({ reason: "invalid" });
    expect(validateDictationShortcut("Hyper+D", true)).toMatchObject({ reason: "invalid" });
    expect(validateDictationShortcut("Ctrl+Mod+J", false)).toMatchObject({ reason: "invalid" });
  });
});

describe("dictation shortcut preference", () => {
  let local: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    local = memoryStorage();
    vi.stubGlobal("localStorage", local);
    vi.stubGlobal("window", { ogb: { platform: "darwin" }, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    resetDictationShortcut();
    local.setItem.mockClear();
    local.removeItem.mockClear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("saves a valid chord for this user and applies it at once", () => {
    expect(setDictationShortcut("Shift+Mod+D")).toEqual({ ok: true, shortcut: "Shift+Mod+D" });
    expect(local.setItem).toHaveBeenCalledWith(DICTATION_SHORTCUT_KEY, "Shift+Mod+D");
    expect(dictationShortcut()).toBe("Shift+Mod+D");
  });

  it("does not save a refused chord", () => {
    expect(setDictationShortcut("Mod+K")).toMatchObject({ ok: false, reason: "conflict" });
    expect(local.setItem).not.toHaveBeenCalled();
    expect(dictationShortcut()).toBe("Mod+D");
  });

  it("reset removes the saved value and returns to ⌘D", () => {
    setDictationShortcut("Alt+Mod+D");
    resetDictationShortcut();
    expect(local.removeItem).toHaveBeenCalledWith(DICTATION_SHORTCUT_KEY);
    expect(dictationShortcut()).toBe("Mod+D");
  });

  it("falls back to the default for a stored value this platform refuses", async () => {
    vi.resetModules();
    local.setItem(DICTATION_SHORTCUT_KEY, "Mod+C");
    const fresh = await import("./dictation-shortcut");
    expect(fresh.dictationShortcut()).toBe("Mod+D");
    local.setItem(DICTATION_SHORTCUT_KEY, "Shift+Mod+M");
    vi.resetModules();
    const again = await import("./dictation-shortcut");
    expect(again.dictationShortcut()).toBe("Shift+Mod+M");
  });

  it("keeps the new chord for the session when storage refuses writes", () => {
    local.setItem.mockImplementation(() => {
      throw new Error("QuotaExceededError");
    });
    expect(setDictationShortcut("Alt+Mod+D")).toMatchObject({ ok: true });
    expect(dictationShortcut()).toBe("Alt+Mod+D");
  });
});

describe("routing the shortcut to a composer", () => {
  const input = (opts: { disabled?: boolean; visible?: boolean } = {}) =>
    ({
      isConnected: true,
      disabled: Boolean(opts.disabled),
      getClientRects: () => (opts.visible === false ? [] : [{}]),
      focus: vi.fn(),
      setSelectionRange: vi.fn(),
      value: "",
    }) as unknown as HTMLTextAreaElement;
  const target = (el: HTMLTextAreaElement | null): DictationTarget => ({ input: () => el, toggle: vi.fn() });

  it("prefers the focused composer, then the newest usable one", () => {
    const a = target(input());
    const b = target(input());
    expect(dictationTargetFor(a.input(), [a, b])).toBe(a);
    expect(dictationTargetFor(null, [a, b])).toBe(b);
  });

  it("skips disabled, hidden and blocked composers", () => {
    const visible = target(input());
    const hidden = target(input({ visible: false }));
    const disabled = target(input({ disabled: true }));
    const blocked = target(null);
    expect(dictationTargetFor(null, [visible, hidden, disabled, blocked])).toBe(visible);
    expect(dictationTargetFor(null, [hidden, disabled, blocked])).toBeNull();
  });

  it("ignores repeats, IME composition, handled presses and other chords", () => {
    const base = { ...press("KeyD", { metaKey: true }), defaultPrevented: false, isComposing: false, repeat: false, target: null };
    expect(shouldHandleDictationKey(base as unknown as KeyboardEvent, "Mod+D", true)).toBe(true);
    expect(shouldHandleDictationKey({ ...base, repeat: true } as unknown as KeyboardEvent, "Mod+D", true)).toBe(false);
    expect(shouldHandleDictationKey({ ...base, isComposing: true } as unknown as KeyboardEvent, "Mod+D", true)).toBe(false);
    expect(shouldHandleDictationKey({ ...base, defaultPrevented: true } as unknown as KeyboardEvent, "Mod+D", true)).toBe(false);
    expect(shouldHandleDictationKey(base as unknown as KeyboardEvent, "Shift+Mod+D", true)).toBe(false);
  });

  it("one window listener toggles the chosen composer and claims the key", () => {
    const listeners = new Map<string, (event: unknown) => void>();
    vi.stubGlobal("localStorage", memoryStorage());
    vi.stubGlobal("window", {
      ogb: { platform: "darwin" },
      addEventListener: vi.fn((type: string, fn: (event: unknown) => void) => listeners.set(type, fn)),
      removeEventListener: vi.fn((type: string) => listeners.delete(type)),
    });
    vi.stubGlobal("document", { activeElement: null });
    resetDictationShortcut();
    const composer = target(input());
    const unregister = registerDictationTarget(composer);
    const preventDefault = vi.fn();
    listeners.get("keydown")?.({ ...press("KeyD", { metaKey: true }), defaultPrevented: false, isComposing: false, repeat: false, target: null, preventDefault });
    expect(composer.toggle).toHaveBeenCalledTimes(1);
    expect(preventDefault).toHaveBeenCalled();

    // A chord changed in Settings applies to the very next press.
    setDictationShortcut("Shift+Mod+D");
    listeners.get("keydown")?.({ ...press("KeyD", { metaKey: true }), defaultPrevented: false, isComposing: false, repeat: false, target: null, preventDefault });
    expect(composer.toggle).toHaveBeenCalledTimes(1);
    listeners.get("keydown")?.({ ...press("KeyD", { metaKey: true, shiftKey: true }), defaultPrevented: false, isComposing: false, repeat: false, target: null, preventDefault });
    expect(composer.toggle).toHaveBeenCalledTimes(2);

    unregister();
    expect(listeners.has("keydown")).toBe(false);
    vi.unstubAllGlobals();
  });
});


describe("finishing composer dictation", () => {
  it("keeps recording state and transcript subscriptions alive while the final result is pending", async () => {
    const { finishComposerDictation } = await import("./dictation-shortcut");
    let cancelled = false;
    let finalized = false;
    await finishComposerDictation({ speechFinish: async () => { finalized = true; } }, () => { cancelled = true; });
    expect(finalized).toBe(true);
    expect(cancelled).toBe(false);
  });
  it("settles unsupported shells and failed finish requests", async () => {
    const { finishComposerDictation } = await import("./dictation-shortcut");
    let cancellations = 0;
    await finishComposerDictation({}, () => { cancellations++; });
    await finishComposerDictation({ speechFinish: async () => { throw new Error("shell disconnected"); } }, () => { cancellations++; });
    expect(cancellations).toBe(2);
  });
});
