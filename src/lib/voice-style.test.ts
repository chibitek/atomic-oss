import { describe, expect, it } from "vitest";

import { loadVoiceStyle, parseVoiceStyle, saveVoiceStyle, VOICE_STYLE_KEY, VOICE_STYLES } from "./voice-style";

function memory() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

describe("voice style preference", () => {
  it("defaults to atom for missing or unknown values", () => {
    expect(parseVoiceStyle(null)).toBe("atom");
    expect(parseVoiceStyle("disco")).toBe("atom");
    expect(loadVoiceStyle(null)).toBe("atom");
  });

  it("accepts every listed style", () => {
    for (const style of VOICE_STYLES) expect(parseVoiceStyle(style)).toBe(style);
  });

  it("saves and loads round trip", () => {
    const store = memory();
    saveVoiceStyle("plasma", store);
    expect(store.getItem(VOICE_STYLE_KEY)).toBe("plasma");
    expect(loadVoiceStyle(store)).toBe("plasma");
  });

  it("falls back when storage throws", () => {
    const broken = { getItem: () => { throw new Error("blocked"); } };
    expect(loadVoiceStyle(broken)).toBe("atom");
  });
});
