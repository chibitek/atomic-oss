import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { t } from "@/lib/i18n";

import { LocalModelMemoryRow, LocalModelServicesRow, ollamaMemoryStatusKey } from "./LocalModelMemorySettings";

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

describe("LocalModelServicesRow", () => {
  it("shows the switch off for a workstation and on for a computer that runs other services", () => {
    const off = renderToStaticMarkup(createElement(LocalModelServicesRow, { initial: false }));
    const on = renderToStaticMarkup(createElement(LocalModelServicesRow, { initial: true }));
    expect(off).toContain(t("settings.localModels.services.title"));
    expect(off).toContain('aria-checked="false"');
    expect(on).toContain('aria-checked="true"');
  });
});
