import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: original.initialState, dispatch: fixture.dispatch }) };
});

import { SidebarChannelsView } from "./SidebarChannelsView";
import type { TeamRoomSummary } from "./TeamRoomsPage";

const room = (id: string, overrides: Partial<TeamRoomSummary> = {}): TeamRoomSummary => ({
  kind: "channel",
  id,
  title: id,
  isOwner: false,
  crossCompany: false,
  companies: [],
  unread: 0,
  archived: false,
  lastMessageAt: null,
  ...overrides,
});

const render = (props: Partial<Parameters<typeof SidebarChannelsView>[0]> = {}) =>
  renderToStaticMarkup(createElement(SidebarChannelsView, { rooms: [], query: "", ...props }));

describe("Channels sidebar view", () => {
  it("keeps the full 'Channels' label in expanded densities", () => {
    const expanded = render({ density: "comfortable" });
    const compact = render({ density: "compact" });
    expect(expanded).toContain(">Channels<");
    expect(compact).toContain(">Channels<");
    expect(expanded).not.toContain("lucide-hash");
  });

  it("collapses the header to a labelled icon in the avatars-only rail", () => {
    // The 80px rail cannot fit the word "Channels" with the expanded padding;
    // it used to overflow and give the sidebar a horizontal scrollbar.
    const markup = render({ density: "icons" });
    expect(markup).toContain('aria-label="Channels"');
    expect(markup).toContain('title="Channels"');
    expect(markup).toContain("lucide-hash");
    expect(markup).not.toContain(">Channels<");
    expect(markup).not.toContain("px-3");
  });

  it("centres and truncates room titles in the rail instead of scrolling sideways", () => {
    const markup = render({ density: "icons", rooms: [room("engineering-announcements")] });
    expect(markup).toContain('aria-label="engineering-announcements"');
    expect(markup).toContain("truncate");
    expect(markup).not.toContain("px-3");
  });

  it("lists only live channels, keeping the unread badge", () => {
    const markup = render({
      rooms: [
        room("general", { unread: 3 }),
        room("legacyroom-zeta", { kind: "room" }),
        room("archived-zeta", { archived: true }),
      ],
    });
    expect(markup).toContain(">general<");
    expect(markup).toContain("3");
    expect(markup).not.toContain("legacyroom-zeta");
    expect(markup).not.toContain("archived-zeta");
  });
});
