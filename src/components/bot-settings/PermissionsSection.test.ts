import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { StoreProvider, type Bot } from "@/state/store";
import { PermissionsSection } from "./PermissionsSection";
import type { useBotSettingsDerived } from "./useBotSettingsDerived";

const render = (overrides: Partial<Bot>) => {
  const bot = { id: "bot", name: "Sample Bot", ...overrides } as Bot;
  const derived = {
    patch: vi.fn(), canCoordinate: true, approvalMode: "ask", trustedModesAvailable: false,
    sectionName: bot.section?.trim() || "General",
  } as unknown as ReturnType<typeof useBotSettingsDerived>;
  return renderToStaticMarkup(createElement(StoreProvider, null, createElement(PermissionsSection, { bot, derived })));
};

it("never offers General's permanent orchestrator as a choice, while preserving team access and named team chiefs", () => {
  for (const bot of [
    { builtin: "chibi", chiefOfStaff: true },
    { builtin: "chibi", chiefOfStaff: false },
    {}, { section: "   " }, { section: "Work", personal: true },
    { builtin: "chibi", section: "Work" },
  ] satisfies Partial<Bot>[]) {
    const html = render(bot);
    expect(html).not.toContain('aria-label="Chief of Staff"');
    expect(html).not.toContain("One for General");
    expect(html).toContain("Approval level");
  }
  expect(render({ builtin: "chibi", chiefOfStaff: true })).toContain("Save team access");
  expect(render({ section: "Work" })).toContain('aria-label="Chief of Staff"');
  expect(render({ section: "Work", chiefOfStaff: true })).toContain("Save team access");
});
