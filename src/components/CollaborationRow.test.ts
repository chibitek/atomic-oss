import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CollaborationRow } from "./CollaborationRow";

const config = vi.hoisted(() => ({ features: { allBotCollaboration: false }, godMode: { enabled: false } }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config }, dispatch: vi.fn() }), api: vi.fn() }));

describe("workspace collaboration switch", () => {
  it("shows the saved choice", () => {
    const markup = renderToStaticMarkup(createElement(CollaborationRow));
    expect(markup).toContain('aria-label="Allow all bots to collaborate"');
    expect(markup).toContain('aria-checked="false"');
    expect(markup).toContain("Chibi stays in charge");
  });
});
