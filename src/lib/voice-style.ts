// Which look full-screen voice mode uses. Atom is the default; the others
// are drawn on a canvas by components/voiceStyleArt.ts. Kept per computer in
// localStorage, like the sidebar preferences.
import { useEffect, useState } from "react";

export const VOICE_STYLES = ["atom", "orb", "plasma", "mesh", "spiro", "stream"] as const;
export type VoiceStyle = (typeof VOICE_STYLES)[number];

export const VOICE_STYLE_KEY = "openmausbot.voiceStyle.v1";
const CHANGED = "openmausbot:voice-style";

export function parseVoiceStyle(value: string | null | undefined): VoiceStyle {
  return VOICE_STYLES.includes(value as VoiceStyle) ? (value as VoiceStyle) : "atom";
}

export function loadVoiceStyle(storage?: Pick<Storage, "getItem"> | null): VoiceStyle {
  try {
    const target = storage === undefined ? (globalThis.localStorage ?? null) : storage;
    return parseVoiceStyle(target?.getItem(VOICE_STYLE_KEY));
  } catch {
    return "atom";
  }
}

export function saveVoiceStyle(style: VoiceStyle, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const target = storage === undefined ? (globalThis.localStorage ?? null) : storage;
    target?.setItem(VOICE_STYLE_KEY, style);
  } catch {
    // Locked-down webviews may reject localStorage; the choice still applies this session.
  }
  globalThis.dispatchEvent?.(new CustomEvent(CHANGED, { detail: style }));
}

/** The current style, updated live when Settings changes it. */
export function useVoiceStyle(): [VoiceStyle, (style: VoiceStyle) => void] {
  const [style, setStyle] = useState<VoiceStyle>(() => loadVoiceStyle());
  useEffect(() => {
    const onChange = (event: Event) => setStyle(parseVoiceStyle((event as CustomEvent<string>).detail));
    const onStorage = (event: StorageEvent) => {
      if (event.key === VOICE_STYLE_KEY) setStyle(parseVoiceStyle(event.newValue));
    };
    globalThis.addEventListener(CHANGED, onChange);
    globalThis.addEventListener("storage", onStorage);
    return () => {
      globalThis.removeEventListener(CHANGED, onChange);
      globalThis.removeEventListener("storage", onStorage);
    };
  }, []);
  return [style, (next) => { setStyle(next); saveVoiceStyle(next); }];
}
