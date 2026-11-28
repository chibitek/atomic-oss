import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { appVersion } from "@/lib/app-links";
import { SidebarVersion } from "./SidebarVersion";

describe("SidebarVersion", () => {
  it("shows the running version in small text", () => {
    const html = renderToStaticMarkup(createElement(SidebarVersion));
    expect(html).toContain(`v${appVersion()}`);
    expect(html).toContain("text-[10px]");
    expect(html).toContain("px-3");
  });

  it("centers under the icon-only sidebar", () => {
    expect(renderToStaticMarkup(createElement(SidebarVersion, { centered: true }))).toContain("text-center");
  });

  describe("Feedback button", () => {
    afterEach(() => {
      Reflect.deleteProperty(globalThis, "window");
    });

    it("sits beside the version when the desktop app can send feedback", () => {
      Object.assign(globalThis, { window: { ogb: { submitFeedback: vi.fn() } } });
      const html = renderToStaticMarkup(createElement(SidebarVersion));
      expect(html).toContain(">Feedback</button>");
      expect(html).toContain("Report a bug or send feedback to Chibitek");
    });

    it("stays out of the icon-only sidebar and the browser", () => {
      Object.assign(globalThis, { window: { ogb: { submitFeedback: vi.fn() } } });
      expect(renderToStaticMarkup(createElement(SidebarVersion, { centered: true }))).not.toContain("<button");
      Reflect.deleteProperty(globalThis, "window");
      expect(renderToStaticMarkup(createElement(SidebarVersion))).not.toContain("<button");
    });
  });
});
