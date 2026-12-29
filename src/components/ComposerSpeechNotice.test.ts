import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ComposerSpeechNotice } from "./ComposerSpeechNotice";

it("renders a compact status with an accessible dismiss button", () => {
  const html = renderToStaticMarkup(createElement(ComposerSpeechNotice, {
    text: "No speech heard. Try the mic again.", pane: null, onDismiss: () => {},
  }));
  expect(html).toContain('role="status"');
  expect(html).toContain('aria-label="Close"');
  expect(html).toContain("truncate");
  expect(html).not.toContain("bg-warning");
});
