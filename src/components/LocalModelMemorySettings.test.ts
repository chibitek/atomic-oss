import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/i18n";

import { LocalModelMemoryRow, ollamaMemoryStatusKey } from "./LocalModelMemorySettings";

const base: DesktopOllamaMemory = { supported: true, enabled: false, applied: false, custom: false, values: {} };

describe("ollamaMemoryStatusKey", () => {
  it("says off when the switch is off, whatever launchd holds", () => {
    expect(ollamaMemoryStatusKey(base)).toBe("settings.localModels.memory.statusOff");
    expect(ollamaMemoryStatusKey({ ...base, applied: true })).toBe("settings.localModels.memory.statusOff");
  });

  it("asks for an Ollama restart once both settings are in place", () => {
    expect(ollamaMemoryStatusKey({ ...base, enabled: true, applied: true })).toBe("settings.localModels.memory.statusOn");
    expect(t("settings.localModels.memory.statusOn")).toMatch(/open it again/);
  });

  it("names a value the person set themselves rather than calling it a failure", () => {
    expect(ollamaMemoryStatusKey({ ...base, enabled: true, custom: true })).toBe("settings.localModels.memory.statusCustom");
  });

  it("reports a failure when the switch is on but nothing was applied", () => {
    expect(ollamaMemoryStatusKey({ ...base, enabled: true })).toBe("settings.localModels.memory.statusFailed");
  });
});

describe("LocalModelMemoryRow", () => {
  it("renders nothing without the desktop bridge (browser or remote page)", () => {
    expect(renderToStaticMarkup(createElement(LocalModelMemoryRow))).toBe("");
  });
});
