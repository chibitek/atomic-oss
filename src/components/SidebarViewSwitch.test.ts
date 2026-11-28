import { describe, expect, it, vi } from "vitest";
import { SidebarViewSwitch } from "./SidebarViewSwitch";

describe("Channels sidebar navigation", () => {
  it.each([
    ["chats", "ArrowLeft", "channels"],
    ["channels", "ArrowRight", "chats"],
    ["teams", "ArrowRight", "channels"],
    ["channels", "ArrowUp", "teams"],
  ] as const)("moves from %s with %s to %s and focuses it", (view, key, expected) => {
    const onChange = vi.fn();
    const focus = vi.fn();
    const querySelector = vi.fn(() => ({ focus }));
    const element = SidebarViewSwitch({ view, onChange });
    element.props.onKeyDown({ key, preventDefault: vi.fn(), currentTarget: { querySelector } });
    expect(onChange).toHaveBeenCalledWith(expected);
    expect(querySelector).toHaveBeenCalledWith(`[data-sidebar-view="${expected}"]`);
    expect(focus).toHaveBeenCalledOnce();
  });
});
