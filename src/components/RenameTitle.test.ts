import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RenameTitle } from "./RenameTitle";

describe("RenameTitle", () => {
  it("does not expose an inert profile button when onActivate is absent", () => {
    const markup = renderToStaticMarkup(createElement(RenameTitle, {
      value: "Maus",
      onCommit: vi.fn(),
      showEditButton: true,
    }));

    expect(markup).not.toContain("Open Maus&#x27;s profile");
    expect(markup).toContain('aria-label="Rename Maus"');
  });

  it("exposes the profile button when onActivate is provided", () => {
    const markup = renderToStaticMarkup(createElement(RenameTitle, {
      value: "Maus",
      onCommit: vi.fn(),
      onActivate: vi.fn(),
      showEditButton: true,
    }));

    expect(markup).toContain("Open Maus&#x27;s profile");
  });

  it("shows a locked name with no way to rename it", () => {
    for (const showEditButton of [false, true]) {
      const markup = renderToStaticMarkup(createElement(RenameTitle, {
        value: "Chibi",
        onCommit: vi.fn(),
        onActivate: vi.fn(),
        showEditButton,
        locked: true,
      }));

      expect(markup).toContain("Chibi");
      expect(markup).toContain("Open Chibi&#x27;s profile");
      expect(markup).not.toContain('aria-label="Rename Chibi"');
      expect(markup).not.toContain("Double-click");
    }
  });
});
