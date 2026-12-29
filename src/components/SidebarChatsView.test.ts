import { createElement, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot, Group } from "@/state/store";
import { recentConversations } from "@/lib/recent-conversations";

const fixture = vi.hoisted(() => ({ state: {} as Partial<AppState>, dispatch: vi.fn() }));
vi.mock("react-dom", () => ({ createPortal: (node: ReactNode) => node }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, ...fixture.state }, dispatch: fixture.dispatch }) };
});

import { ConversationRow, conversationSections, PINNED_GRID_LIMIT, SidebarChatsView } from "./SidebarChatsView";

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

type ElementProps = { children?: ReactNode; onClick?: (event: MouseEvent) => void; [key: string]: unknown };
const render = (props: Partial<Parameters<typeof SidebarChatsView>[0]> = {}) =>
  renderToStaticMarkup(createElement(SidebarChatsView, { density: "comfortable", query: "", onBotMenu: vi.fn(), onRoomMenu: vi.fn(), ...props }));

beforeEach(() => {
  fixture.state = { bots: [], groups: [], selectedId: undefined, activeView: "chat", pendingQueued: {} };
  fixture.dispatch.mockClear();
  vi.stubGlobal("window", { innerWidth: 1024, innerHeight: 768 });
  vi.stubGlobal("document", { body: {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("Chats view pinned grid", () => {
  it("shows pinned bots, a pinned Chief of Staff, and pinned group chats in pin order with large avatars", () => {
    fixture.state.bots = [
      bot("chibi", { chiefOfStaff: true, section: "Work", pinned: true, pinnedAt: 20 }),
      bot("writer", { pinned: true, pinnedAt: 5 }),
      bot("plain"),
    ];
    fixture.state.groups = [room("launch", ["writer", "plain"], { pinned: true, pinnedAt: 10 })];
    const markup = render();
    const tiles = [...markup.matchAll(/data-sidebar-pinned-tile="([^"]+)"/g)].map((match) => match[1]);
    expect(tiles).toEqual(["writer", "launch", "chibi"]);
    // BotAvatar's mascot at tile size, not an initials circle
    expect(markup).toContain('width="58px" height="58px"');
    expect(markup).not.toContain('data-sidebar-pinned-tile="plain"');
  });

  it("shows nine tiles and a +N tile for the rest", () => {
    fixture.state.bots = Array.from({ length: PINNED_GRID_LIMIT + 3 }, (_, index) => bot(`bot${index}`, { pinned: true, pinnedAt: index + 1 }));
    const markup = render();
    expect([...markup.matchAll(/data-sidebar-pinned-tile=/g)]).toHaveLength(PINNED_GRID_LIMIT);
    expect(markup).toContain("+3");
    expect(markup).toContain('aria-label="Show 3 more pinned"');
  });

  it("marks a tile waiting, working, or unread with the tree's colors", () => {
    fixture.state.bots = [
      bot("waiting", { pinned: true, pinnedAt: 1, activity: "waiting-on-you" }),
      bot("working", { pinned: true, pinnedAt: 2, busy: true, activity: "working" }),
      bot("unread", { pinned: true, pinnedAt: 3, unread: true }),
    ];
    const markup = render();
    expect(markup).toContain('data-status-dot="waiting"');
    expect(markup).toContain('data-status-dot="working"');
    expect(markup).toContain('data-status-dot="unread"');
    expect(markup).toContain('aria-label="Waiting · Waiting on you"');
  });

  it("hides the grid while searching and keeps pins in the collapsed rail", () => {
    fixture.state.bots = [bot("writer", { pinned: true, pinnedAt: 1 }), bot("plain")];
    expect(render({ query: "plain" })).not.toContain("data-sidebar-pinned-grid");
    const rail = render({ density: "icons" });
    expect(rail).toContain('data-sidebar-pinned-tile="writer"');
    expect(rail).toContain('data-sidebar-conversation-row="plain"');
    expect(rail).not.toContain('data-sidebar-conversation-row="writer"');
  });
});

describe("Chats view conversation list", () => {
  it("lists one row per bot and room, newest activity first, with the latest preview and a waiting indicator", () => {
    fixture.state.bots = [
      bot("atlas", {
        activity: "waiting-on-you",
        tasks: [
          { threadId: "atlas-1", title: "Approve deploy", createdAt: 1, updatedAt: 10 },
          { threadId: "atlas-2", title: "Budget", createdAt: 1, updatedAt: 50, lastPreview: "Numbers are in", lastRole: "bot", activity: "idle" },
        ],
      }),
      bot("scout", { tasks: [{ threadId: "scout-1", title: "Scan", createdAt: 1, updatedAt: 5, lastPreview: "Found three", unread: true }] }),
    ];
    fixture.state.groups = [room("launch", ["atlas"], { tasks: [{ threadId: "launch-t1", title: "Kickoff", createdAt: 1, updatedAt: 30, lastPreview: "Ship it", lastRole: "user" }] })];
    const markup = render();
    const rows = [...markup.matchAll(/data-sidebar-conversation-row="([^"]+)"/g)].map((match) => match[1]);
    // bots first, then group chats, each newest first (feedback 6f920dc6)
    expect(rows).toEqual(["atlas", "scout", "launch"]);
    expect(markup).toContain('data-conversation-thread="atlas-2"');
    expect(markup).toContain("Waiting on you");
    expect(markup).not.toContain("bg-warning/10");
    expect(markup).toContain("You: Ship it");
    expect(markup).toContain("Found three");
    expect(markup).toContain('aria-label="Scout · Found three · Unread"');
    expect(markup).toContain("data-unread-dot");
    // per-thread rows and their hover action are gone
    expect(markup).not.toContain("Approve deploy");
    expect(markup).not.toContain("New conversation with");
  });

  it("compact density makes the list visibly tighter than comfortable (feedback 2efa47b6)", () => {
    fixture.state.bots = [
      bot("atlas", { tasks: [{ threadId: "atlas-1", title: "Plan", createdAt: 1, updatedAt: 20, lastPreview: "Drafted the plan", lastRole: "bot" }] }),
      bot("muse", { activity: "waiting-on-you", tasks: [{ threadId: "muse-1", title: "Review", createdAt: 1, updatedAt: 10, lastPreview: "Needs a call", lastRole: "bot" }] }),
      bot("quiet", { unread: true, tasks: [{ threadId: "quiet-1", title: "Notes", createdAt: 1, updatedAt: 5, lastPreview: "Saved notes", lastRole: "bot" }] }),
    ];
    const comfortable = render({ density: "comfortable" });
    const compact = render({ density: "compact" });
    expect(comfortable).not.toBe(compact);
    // comfortable keeps the 40px avatar, the roomy padding and the last message
    expect(comfortable).toContain("py-2");
    expect(comfortable).toContain(">Drafted the plan<");
    // compact: 30px avatars, tighter rows, no last message for a quiet chat
    expect(compact).toContain("py-1");
    expect(compact).not.toContain("py-2");
    expect(compact).not.toContain(">Drafted the plan<");
    expect(compact).not.toContain(">Saved notes<");
    expect(compact).toContain(`width="30px"`);
    // a chat that needs the person still says so, and unread keeps its dot
    expect(compact).toContain("Waiting on you");
    expect(compact).toContain("data-unread-dot");
    expect(compact).toContain('aria-label="Quiet · Saved notes · Unread"');
  });

  it("keeps bots and group chats apart under their own headings (feedback 6f920dc6)", () => {
    fixture.state.bots = [
      bot("atlas", { tasks: [{ threadId: "atlas-1", title: "Plan", createdAt: 1, updatedAt: 10 }] }),
      bot("scout", { tasks: [{ threadId: "scout-1", title: "Scan", createdAt: 1, updatedAt: 30 }] }),
    ];
    fixture.state.groups = [room("launch", ["atlas", "scout"], { tasks: [{ threadId: "launch-t1", title: "Kickoff", createdAt: 1, updatedAt: 50 }] })];
    const markup = render();
    expect(markup).toContain('data-sidebar-chats-section="bot"');
    expect(markup).toContain('data-sidebar-chats-section="room"');
    expect(markup).toContain(">Bots<");
    expect(markup).toContain(">Group chats<");
    const rows = [...markup.matchAll(/data-sidebar-conversation-row="([^"]+)"/g)].map((match) => match[1]);
    // the group chat is the newest conversation but still sits under its own heading
    expect(rows).toEqual(["scout", "atlas", "launch"]);
    expect(markup.indexOf(">Bots<")).toBeLessThan(markup.indexOf('data-sidebar-conversation-row="scout"'));
    expect(markup.indexOf('data-sidebar-conversation-row="atlas"')).toBeLessThan(markup.indexOf(">Group chats<"));
    expect(markup.indexOf(">Group chats<")).toBeLessThan(markup.indexOf('data-sidebar-conversation-row="launch"'));
  });

  it("shows no headings when only one kind of conversation exists", () => {
    fixture.state.bots = [bot("atlas"), bot("scout")];
    const markup = render();
    expect(markup).not.toContain(">Bots<");
    expect(markup).not.toContain(">Group chats<");
    expect(markup).toContain('aria-label="Conversations"');
    expect(conversationSections([])).toEqual([]);
  });

  it("the avatars-only rail puts a divider between bots and group chats", () => {
    fixture.state.bots = [bot("atlas")];
    fixture.state.groups = [room("launch", ["atlas"])];
    const markup = render({ density: "icons" });
    const rows = [...markup.matchAll(/data-sidebar-conversation-row="([^"]+)"/g)].map((match) => match[1]);
    expect(rows).toEqual(["atlas", "launch"]);
    expect(markup).toContain("data-sidebar-chats-divider");
    expect(render({ density: "icons", query: "" })).toBe(markup);
    fixture.state.groups = [];
    expect(render({ density: "icons" })).not.toContain("data-sidebar-chats-divider");
  });

  it("shows a working indicator for a bot with any working thread", () => {
    fixture.state.bots = [bot("atlas", { tasks: [
      { threadId: "atlas-1", title: "Now", createdAt: 2 },
      { threadId: "atlas-2", title: "Background", createdAt: 1, busy: true, activity: "working" },
    ] })];
    const markup = render();
    expect(markup).toContain('data-status-dot="working"');
    expect(markup).toContain('aria-label="Atlas · Working"');
  });

  it("does not repeat pinned bots and rooms, and lists every other one without a cap", () => {
    fixture.state.bots = [
      bot("chibi", { builtin: "chibi", pinned: true, pinnedAt: 1 }),
      ...Array.from({ length: 60 }, (_, index) => bot(`bot${index}`)),
    ];
    fixture.state.groups = [room("launch", [], { pinned: true, pinnedAt: 2 })];
    const markup = render();
    const tiles = [...markup.matchAll(/data-sidebar-pinned-tile="([^"]+)"/g)].map((match) => match[1]);
    expect(tiles).toEqual(["chibi", "launch"]);
    expect(markup).not.toContain('data-sidebar-conversation-row="chibi"');
    expect(markup).not.toContain('data-sidebar-conversation-row="launch"');
    expect([...markup.matchAll(/data-sidebar-conversation-row=/g)]).toHaveLength(60);
    expect(markup).not.toContain("Show 3 more");
    // search hides the grid, so it looks through pinned ones too
    expect(render({ query: "chibi" })).toContain('data-sidebar-conversation-row="chibi"');
  });

  it("opens a bot row and a room row on their most recent thread", () => {
    const atlas = bot("atlas", { threadId: "atlas-1", tasks: [{ threadId: "atlas-1", title: "Earlier", createdAt: 0 }, { threadId: "atlas-2", title: "Now", createdAt: 1 }] });
    const current = bot("scout", { tasks: [{ threadId: "scout-1", title: "Only", createdAt: 1 }] });
    const launch = room("launch", ["atlas"], { tasks: [{ threadId: "launch-t1", title: "Kickoff", createdAt: 0 }, { threadId: "launch-t2", title: "Retro", createdAt: 1 }] });
    const rows = recentConversations({ bots: [atlas, current], groups: [launch] });
    const click = (ownerId: string) => {
      const conversation = rows.find((row) => row.ownerId === ownerId)!;
      let tree: ReactNode;
      function Capture() {
        tree = ConversationRow({ conversation, current: false, bots: [atlas, current], bot: conversation.kind === "bot" ? [atlas, current].find((b) => b.id === ownerId) : undefined, group: conversation.kind === "room" ? launch : undefined, onMenu: vi.fn(), now: 10 });
        return tree;
      }
      renderToStaticMarkup(createElement(Capture));
      fixture.dispatch.mockClear();
      (tree as ReactElement<ElementProps>).props.onClick!({} as MouseEvent);
      return fixture.dispatch.mock.calls.map(([action]) => action);
    };
    expect(click("atlas")).toEqual([{ type: "switchTask", botId: "atlas", threadId: "atlas-2" }]);
    expect(click("scout")).toEqual([{ type: "select", id: "scout" }]);
    expect(click("launch")).toEqual([{ type: "switchGroupTask", groupId: "launch", threadId: "launch-t2" }]);
  });

  it("reserves the selection background for the open bot even when another bot is waiting", () => {
    fixture.state.bots = [bot("muse", { busy: true }), bot("superdoer", { activity: "waiting-on-you" })];
    for (const selectedId of ["muse", "superdoer"]) {
      fixture.state.selectedId = selectedId;
      const markup = render();
      const rows = [...markup.matchAll(/<button[^>]*data-sidebar-conversation-row="([^"]+)"[^>]*>/g)];
      expect(rows).toHaveLength(2);
      for (const [tag, id] of rows) {
        expect(tag.includes('aria-current="page"')).toBe(id === selectedId);
        expect(tag.includes(' bg-raised/70')).toBe(id === selectedId);
        expect(tag).not.toContain("bg-warning");
        expect(tag).not.toContain("ring-warning");
      }
      expect(markup).toContain("Waiting on you");
      expect(markup).toContain('data-status-dot="waiting"');
    }
  });

  it("says when there is nothing to show", () => {
    fixture.state.bots = [bot("atlas", { hidden: true })];
    expect(render()).toContain("No conversations yet");
    fixture.state.bots = [bot("atlas", { pinned: true, pinnedAt: 1 })];
    expect(render()).not.toContain("No conversations yet");
    fixture.state.bots = [bot("atlas")];
    expect(render({ query: "z" })).toContain("Nothing matches");
  });
});
