import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { HITL_GATE_MARKER, HITL_ROUTINE_TEMPLATES } from "../../../shared/hitl-routine-templates";
import { HitlTemplateChoices } from "./HitlTemplateChoices";

describe("HitlTemplateChoices", () => {
  it("lists the four review templates with the approval note", () => {
    const html = renderToStaticMarkup(createElement(HitlTemplateChoices, { onPick: vi.fn() }));
    for (const template of HITL_ROUTINE_TEMPLATES) expect(html).toContain(template.name);
    expect(html.match(/Use template:/g)).toHaveLength(4);
    expect(html).toContain("Added paused. Nothing is sent or published without your approval.");
  });

  it("hands the picked template, gate marker included, to the editor", () => {
    const onPick = vi.fn();
    HitlTemplateChoices({ onPick }).props.children[1][1].props.onClick();
    expect(onPick).toHaveBeenCalledWith(HITL_ROUTINE_TEMPLATES[1]);
    expect(onPick.mock.calls[0][0].prompt.startsWith(HITL_GATE_MARKER)).toBe(true);
  });
});
