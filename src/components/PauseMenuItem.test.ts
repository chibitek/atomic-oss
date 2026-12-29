import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const view = vi.hoisted(() => ({ admin: true, config: { paused: { bots: [] as string[], teams: [] as string[] }, heldBots: [] as string[] } }));
vi.mock("@/state/store", () => ({ useStore: () => ({ state: { config: view.config }, dispatch: vi.fn() }) }));
vi.mock("@/lib/use-owner-or-admin", () => ({ useOwnerOrAdmin: () => view.admin }));
import { PauseMenuItem } from "./PauseMenuItem";

const render = (kind: "bot" | "team", id: string) => renderToStaticMarkup(createElement(PauseMenuItem, { kind, id, iconSize: 16, className: "", onDone: vi.fn() }));
beforeEach(() => { view.admin = true; view.config = { paused: { bots: [], teams: [] }, heldBots: [] }; });

it("offers Pause, then Resume once paused", () => {
  expect(render("bot", "ada")).toContain("Pause bot");
  expect(render("team", "Sales")).toContain("Pause team");
  view.config = { paused: { bots: ["ada"], teams: ["Sales"] }, heldBots: ["ada"] };
  expect(render("bot", "ada")).toContain("Resume bot");
  expect(render("team", "Sales")).toContain("Resume team");
});

it("sends a bot paused with its team to the team's menu", () => {
  view.config = { paused: { bots: [], teams: ["Sales"] }, heldBots: ["ada"] };
  const markup = render("bot", "ada");
  expect(markup).toContain("disabled");
  expect(markup).toContain("Paused with its team");
});

it("offers nothing to someone who is not the owner or an Administrator", () => {
  view.admin = false;
  expect(render("bot", "ada")).toBe("");
});
