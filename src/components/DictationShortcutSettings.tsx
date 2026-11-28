// Settings row for the composer's dictation shortcut: click, press the keys
// you want, done. The chord is validated against the system's and Atomic's
// own shortcuts before it is saved, and takes effect at once.
import { useState, type KeyboardEvent } from "react";

import { cn } from "@/lib/cn";
import {
  DEFAULT_DICTATION_SHORTCUT,
  formatShortcut,
  resetDictationShortcut,
  setDictationShortcut,
  shortcutFromEvent,
  useDictationShortcut,
  validateDictationShortcut,
  type ShortcutValidation,
} from "@/lib/dictation-shortcut";
import { t } from "@/lib/i18n";
import { isMacPlatform } from "@/lib/keyboard-shortcuts";
import { SettingRow } from "./SettingsPrimitives";

const MODIFIER_CODES = /^(Meta|Control|Alt|Shift|OS)(Left|Right)?$|^CapsLock$|^Fn/;

function problem(check: ShortcutValidation, pressed: string): string | null {
  if (check.ok) return null;
  const shortcut = formatShortcut(pressed);
  switch (check.reason) {
    case "needsModifier":
      return t("settings.dictationShortcut.needsModifier", { modifier: isMacPlatform() ? "⌘" : "Ctrl" });
    case "reserved":
      return t("settings.dictationShortcut.reserved", { shortcut });
    case "conflict":
      return t("settings.dictationShortcut.conflict", { shortcut });
    default:
      return t("settings.dictationShortcut.invalid");
  }
}

export function DictationShortcutRow() {
  const shortcut = useDictationShortcut();
  const [listening, setListening] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const label = formatShortcut(shortcut);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!listening) return;
    // Tab still leaves the control; everything else is the recording.
    if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      setListening(false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      setListening(false);
      return;
    }
    if (MODIFIER_CODES.test(event.nativeEvent.code)) return; // wait for the key itself
    const pressed = shortcutFromEvent(event.nativeEvent);
    if (!pressed) {
      setSaved("");
      setError(t("settings.dictationShortcut.invalid"));
      return;
    }
    const check = validateDictationShortcut(pressed);
    if (!check.ok) {
      setSaved("");
      setError(problem(check, pressed) ?? "");
      return;
    }
    setDictationShortcut(check.shortcut);
    setError("");
    setSaved(t("settings.dictationShortcut.saved", { shortcut: formatShortcut(check.shortcut) }));
    setListening(false);
  };

  return (
    <SettingRow
      title={t("settings.dictationShortcut.title")}
      subtitle={t("settings.dictationShortcut.subtitle")}
      message={
        error ? (
          <p role="alert" className="text-danger">{error}</p>
        ) : saved ? (
          <p role="status" className="text-ink-secondary">{saved}</p>
        ) : null
      }
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          aria-label={t("settings.dictationShortcut.current", { shortcut: label })}
          aria-pressed={listening}
          title={t("settings.dictationShortcut.change")}
          onClick={() => {
            setError("");
            setSaved("");
            setListening((value) => !value);
          }}
          onKeyDown={onKeyDown}
          onBlur={() => setListening(false)}
          className={cn(
            "min-w-[7rem] rounded-lg border px-3 py-1.5 text-[13px] font-medium",
            listening
              ? "border-accent bg-accent/10 text-ink"
              : "border-hairline/40 bg-inset text-ink hover:border-hairline",
          )}
        >
          {listening ? (
            t("settings.dictationShortcut.listening")
          ) : (
            <kbd className="font-sans">{label}</kbd>
          )}
        </button>
        <button
            type="button"
            disabled={shortcut === DEFAULT_DICTATION_SHORTCUT}
            onClick={() => {
              resetDictationShortcut();
              setListening(false);
              setError("");
              setSaved(t("settings.dictationShortcut.saved", { shortcut: formatShortcut(DEFAULT_DICTATION_SHORTCUT) }));
            }}
            className="whitespace-nowrap text-[12px] text-ink-secondary underline-offset-2 enabled:hover:text-ink enabled:hover:underline disabled:opacity-40"
          >
            {t("settings.dictationShortcut.reset")}
          </button>
      </div>
    </SettingRow>
  );
}
