import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const captured = vi.hoisted(() => ({ items: [] as Array<{ key: string; label: string; onSelect: () => void }> }));
vi.mock("./SidebarPopoverMenu", () => ({
  SidebarPopoverMenu: (props: { items: Array<{ key: string; label: string; onSelect: () => void }> }) => {
    captured.items = props.items;
    return null;
  },
}));
vi.mock("./HandbookDialog", () => ({ HandbookDialog: ({ open }: { open: boolean }) => (open ? "handbook-open" : null) }));

import { handbookToolItem, SidebarMoreMenu } from "./SidebarMoreMenu";

describe("Tools menu Handbook button (feedback 62cb4f54)", () => {
  it("adds the Atomic Handbook as its own last row after the page items", () => {
    const page = { key: "plugins", label: "Marketplace", onSelect: vi.fn() };
    renderToStaticMarkup(createElement(SidebarMoreMenu, { items: [page] }) as ReactElement);
    expect(captured.items.map((item) => item.key)).toEqual(["plugins", "handbook"]);
    expect(captured.items.at(-1)?.label).toBe("Atomic Handbook");
  });

  it("selecting the row calls the opener, and it is not a feedback button", () => {
    const open = vi.fn();
    const item = handbookToolItem(open);
    item.onSelect();
    expect(open).toHaveBeenCalledOnce();
    // exactly one Stiki-governed Send Feedback button lives in the profile menu
    expect(item.label.toLowerCase()).not.toContain("feedback");
  });
});
