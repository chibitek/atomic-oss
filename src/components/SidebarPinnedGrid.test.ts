import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, Group } from "@/state/store";
import { pinnedSidebarEntries } from "@/lib/sidebar-layout";

const fixture = vi.hoisted(() => ({ state: {} as Partial<AppState>, dispatch: vi.fn(), api: vi.fn() }));
vi.mock("react-dom", () => ({ createPortal: (node: ReactNode) => node }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return {
    ...original,
    api: fixture.api,
    useStore: () => ({ state: { ...original.initialState, ...fixture.state }, dispatch: fixture.dispatch }),
  };
});

import { PinnedTileMenu, pinMoveDirection, usePinOrder, type PinOrder } from "./SidebarPinnedGrid";
import { SidebarChatsView } from "./SidebarChatsView";

const bot = (id: string, overrides: Partial<Bot> = {}): Bot => ({
  id, threadId: `${id}-1`, name: id[0]!.toUpperCase() + id.slice(1), title: "", description: "",
  notifications: true, color: "green", unread: false,
  modelSelection: { instanceId: "fake", model: "test" }, messages: [],
  tasks: [{ threadId: `${id}-1`, title: `${id} thread`, createdAt: 1 }],
  ...overrides,
});
const room = (id: string, memberIds: string[], overrides: Partial<Group> = {}): Group => ({
  id, name: `${id} room`, threadId: `${id}-t1`, memberIds, defaultResponder: { kind: "mentions" }, bulletin: "",
  unread: false, createdAt: 1, messages: [], tasks: [{ threadId: `${id}-t1`, title: "Kickoff", createdAt: 1 }],
  ...overrides,
});

const render = () => renderToStaticMarkup(createElement(SidebarChatsView, { density: "comfortable", query: "", onBotMenu: vi.fn(), onRoomMenu: vi.fn() }));

/** The hook as the grid gets it: the same entries, the same moves. */
function captureOrder(): PinOrder {
  let order: PinOrder | undefined;
  function Capture() {
    order = usePinOrder(pinnedSidebarEntries(fixture.state.bots ?? [], fixture.state.groups ?? []));
    return null;
  }
  renderToStaticMarkup(createElement(Capture));
  return order!;
}

beforeEach(() => {
  fixture.state = {
    bots: [
      bot("chibi", { builtin: "chibi", chiefOfStaff: true, pinned: true, pinnedAt: 1 }),
      bot("atlas", { pinned: true, pinnedAt: 10 }),
      bot("nova", { pinned: true, pinnedAt: 30 }),
    ],
    groups: [room("launch", ["atlas"], { pinned: true, pinnedAt: 20 })],
    selectedId: undefined, activeView: "chat", pendingQueued: {},
  };
  fixture.dispatch.mockClear();
  fixture.api.mockReset().mockResolvedValue({ pins: [] });
  vi.stubGlobal("window", { innerWidth: 1024, innerHeight: 768 });
  vi.stubGlobal("document", { body: {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

const sent = () => fixture.api.mock.calls.map(([path, init]) => ({ path, method: init.method, body: JSON.parse(init.body) }));

describe("pinned grid reorder", () => {
  it("makes every tile but Chibi draggable and keyboard-movable, with a live region", () => {
    const markup = render();
    const tile = (id: string) => markup.match(new RegExp(`<button[^>]*data-sidebar-pinned-tile="${id}"[^>]*>`))![0];
    expect(tile("chibi")).toContain('draggable="false"');
    expect(tile("chibi")).not.toContain("aria-keyshortcuts");
    for (const id of ["atlas", "launch", "nova"]) {
      expect(tile(id)).toContain('draggable="true"');
      expect(tile(id)).toContain('aria-keyshortcuts="Alt+ArrowLeft Alt+ArrowRight"');
      expect(tile(id)).toContain('aria-describedby="sidebar-pinned-reorder-hint"');
    }
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain("Drag to reorder, or press Alt with an arrow key");
  });

  it("does not offer reordering on a remote client", () => {
    vi.stubGlobal("window", { innerWidth: 1024, innerHeight: 768, ogb: { remoteClient: { active: true } } });
    expect(render()).not.toContain('draggable="true"');
    const order = captureOrder();
    order.move(order.entries[1]!, 1);
    expect(fixture.api).not.toHaveBeenCalled();
  });

  it("saves a keyboard move and a drop from the array it draws", () => {
    const order = captureOrder();
    expect(order.entries.map((entry) => entry.id)).toEqual(["chibi", "atlas", "launch", "nova"]);
    expect(order.canMove(order.entries[1]!, -1)).toBe(false);
    expect(order.canMove(order.entries[0]!, 1)).toBe(false);
    order.move(order.entries[1]!, 1);
    order.drop("bot:nova", "bot:atlas", "before");
    order.drop("bot:chibi", "bot:nova", "after");
    expect(sent()).toEqual([
      { path: "/api/pins/order", method: "PUT", body: { order: [{ kind: "room", id: "launch" }, { kind: "bot", id: "atlas" }, { kind: "bot", id: "nova" }] } },
      { path: "/api/pins/order", method: "PUT", body: { order: [{ kind: "bot", id: "nova" }, { kind: "bot", id: "atlas" }, { kind: "room", id: "launch" }] } },
    ]);
  });

  it("puts Move left and Move right in the tile menu, disabled at the ends, never for Chibi", () => {
    const order = captureOrder();
    const menu = (index: number) => renderToStaticMarkup(createElement(PinnedTileMenu, { menu: { entry: order.entries[index]!, x: 0, y: 0 }, order, onClose: vi.fn() }));
    expect(menu(0)).not.toContain("data-pin-move");
    expect(menu(1)).toMatch(/data-pin-move="left" disabled=""/);
    expect(menu(1)).toContain("Move right");
    expect(menu(3)).toMatch(/data-pin-move="right" disabled=""/);
  });

  it("reads Alt with an arrow as a move", () => {
    expect(pinMoveDirection({ altKey: true, key: "ArrowLeft" })).toBe(-1);
    expect(pinMoveDirection({ altKey: true, key: "ArrowDown" })).toBe(1);
    expect(pinMoveDirection({ altKey: false, key: "ArrowRight" })).toBeNull();
    expect(pinMoveDirection({ altKey: true, key: "Enter" })).toBeNull();
  });
});
