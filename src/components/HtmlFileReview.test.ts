import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ChatMarkdown } from "./ChatMarkdown";
import { HtmlReviewFrame, isHtmlFile } from "./HtmlFileReview";

describe("HTML review", () => {
  it("offers review beside save for authorized HTML links, rendering a sandboxed page rather than code", () => {
    const html = renderToStaticMarkup(createElement(ChatMarkdown, {
      text: "[Intake specification](/workspace/intake.html)",
      message: { threadId: "thread", messageId: "message" },
    }));
    expect(html).toContain("Click to review");
    expect(html).toContain("Save a copy");
    expect(html).not.toContain('href="/workspace/intake.html"');
    const frame = renderToStaticMarkup(createElement(HtmlReviewFrame, { html: "<h1>Intake</h1><script>alert(1)</script>", name: "Intake" }));
    expect(frame).toContain('<iframe title="Intake" sandbox=""');
    expect(frame).toContain("srcDoc=");
    expect(frame).toContain("Content-Security-Policy");
    expect(frame).not.toContain("allow-scripts");
    expect(frame).not.toContain("allow-same-origin");
    const legacy = renderToStaticMarkup(createElement(ChatMarkdown, { text: "[Intake](/workspace/intake.html)" }));
    expect(legacy).not.toContain("Click to review");
    expect(isHtmlFile("/workspace/intake.HTML")).toBe(true);
    expect(isHtmlFile("/workspace/intake.pdf")).toBe(false);
  });
});
