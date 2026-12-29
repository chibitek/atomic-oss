import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppState, Bot } from "@/state/store";

const fixture = vi.hoisted(() => ({ state: {} as Partial<AppState>, dispatch: vi.fn() }));
vi.mock("react-dom", () => ({ createPortal: (node: ReactNode) => node }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, ...fixture.state }, dispatch: fixture.dispatch }) };
});
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({}) }));

import { SidebarTreeView } from "./SidebarTreeView";

const bot = (id: string, overrides: Partial<Bot> = {}): Bot => ({
  id, threadId: `${id}-1`, name: id[0]!.toUpperCase() + id.slice(1), title: "", description: "",
  notifications: true, color: "green", unread: false,
  modelSelection: { instanceId: "fake", model: "test" }, messages: [],
  tasks: [{ threadId: `${id}-1`, title: `${id} thread`, createdAt: 1 }],
  ...overrides,
});

const render = (props: Partial<Parameters<typeof SidebarTreeView>[0]> = {}) =>
  renderToStaticMarkup(createElement(SidebarTreeView, {
    density: "comfortable", query: "",
    matchingBots: fixture.state.bots ?? [], visibleGroups: fixture.state.groups ?? [],
    collapsedSections: [], setCollapsedSections: () => {},
    sectionOrder: [], setSectionOrder: () => {},
    teamMenuReturn: { current: null },
    setMenu: () => {}, setRoomMenu: () => {}, setTeamMenu: () => {},
    setDeletingTeam: () => {}, setMoveToTeam: () => {},
    ...props,
  }));

beforeEach(() => {
  fixture.state = { bots: [], groups: [], sections: [], pendingQueued: {} };
  fixture.dispatch.mockClear();
  vi.stubGlobal("window", { innerWidth: 1024, innerHeight: 768 });
  vi.stubGlobal("document", { body: {} });
});
afterEach(() => { vi.unstubAllGlobals(); });

describe("Teams view", () => {
  it("lists the orchestrator inside its General team with an attach-bots control, before named teams", () => {
    fixture.state.bots = [
      bot("chibi", { builtin: "chibi", chiefOfStaff: true }),
      bot("plain"),
      bot("scout", { section: "Work", chiefOfStaff: true }),
      bot("writer", { section: "Work" }),
    ];
    fixture.state.sections = ["Work"];
    const markup = render();
    expect([...markup.matchAll(/data-sidebar-section-id="([^"]+)"/g)].map((match) => match[1]))
      .toEqual(["builtin:general", "section:Work"]);
    expect(markup).toContain('data-section="General"');
    expect(markup).toContain('aria-label="Add bots to General"');
    expect(markup).toContain('aria-label="Add or remove bots in Work"');
    // The built-in team is never renamed or deleted from a context menu.
    expect(markup).not.toContain('aria-label="Delete General section"');
    expect(markup).toContain('aria-label="Delete Work section"');
    // Chibi, the orchestrator, rows inside General, before the named team.
    expect(markup.indexOf('aria-label="Actions for Chibi"')).toBeGreaterThan(-1);
    expect(markup.indexOf('aria-label="Actions for Chibi"')).toBeLessThan(markup.indexOf('data-sidebar-section-id="section:Work"'));
  });

  it("drops the General section only when no bot belongs to the orchestrator's team", () => {
    fixture.state.bots = [bot("writer", { section: "Work" })];
    fixture.state.sections = ["Work"];
    const markup = render();
    expect(markup).not.toContain('data-sidebar-section-id="builtin:general"');
    expect(markup).toContain('data-sidebar-section-id="section:Work"');
  });
});
