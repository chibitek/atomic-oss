import { describe, expect, it } from "vitest";

import { sidebarHeaderMenuClass } from "./SidebarComposeMenu";

// The header buttons (compose pencil, density, attention, more) sit against
// the window's left edge; a right-anchored menu under them rendered partly
// off screen.
describe("sidebar header menu placement", () => {
  it("opens menus at the button's left edge so they grow into the window", () => {
    const classes = sidebarHeaderMenuClass.split(" ");
    expect(classes).toContain("top-full");
    expect(classes).toContain("left-0");
    expect(classes).not.toContain("right-0");
  });
});
