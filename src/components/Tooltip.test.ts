import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Tooltip } from "./Tooltip";
import { TOOLTIP_SHOW_DELAY_MS } from "@/lib/tooltip";

describe("Tooltip", () => {
  it("renders the trigger untouched and keeps the label unmounted until hover dwell", () => {
    const markup = renderToStaticMarkup(
      createElement(Tooltip, { label: "Find in conversation (⌘F)", children: createElement("button", { "aria-label": "Find" }, "x") }),
    );
    expect(markup).toContain('<button aria-label="Find">x</button>');
    // The description must not ship in the initial markup: it mounts only
    // after the dwell delay, and nothing carries a slow native `title`.
    expect(markup).not.toContain('role="tooltip"');
    expect(markup).not.toContain("Find in conversation");
    expect(markup).not.toContain("title=");
  });

  it("answers hover four times faster than Chromium's native title", () => {
    // Chromium holds a `title` tooltip for ~1.5 s before painting it, which
    // was the "descriptions take too long to load" report. Keep the custom
    // delay comfortably under half a second, and nonzero so a passing cursor
    // crossing the header does not flash every description it touches.
    expect(TOOLTIP_SHOW_DELAY_MS).toBeGreaterThan(0);
    expect(TOOLTIP_SHOW_DELAY_MS).toBeLessThan(500);
  });
});
