import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { DictationShortcutRow } from "./DictationShortcutSettings";

describe("DictationShortcutRow", () => {
  beforeEach(() => {
    setLocale("en");
    vi.stubGlobal("window", { ogb: { platform: "darwin" }, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the current shortcut with a recorder and a reset control", () => {
    const html = renderToStaticMarkup(createElement(DictationShortcutRow));
    expect(html).toContain("Dictation shortcut");
    expect(html).toContain("⌘D");
    expect(html).toContain('aria-label="Dictation shortcut: ⌘D"');
    expect(html).toContain("Reset to default");
    // nothing to reset while the default is in use
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Reset to default<\/button>/);
  });

  it("labels the chord for Windows and Linux", () => {
    vi.stubGlobal("window", { ogb: { platform: "win32" }, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    expect(renderToStaticMarkup(createElement(DictationShortcutRow))).toContain("Ctrl+D");
  });
});
