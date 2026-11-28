// The MCP Marketplace must stay one obvious click away: the sidebar's Tools
// menu names it and opens Settings > Marketplace, the Plugins window still
// opens on the Marketplace even after a visit to MCP servers, and the Add-ons
// tab links to it (and back).
import { Children, createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ dispatch: vi.fn() }));
vi.mock("@/state/store", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/state/store")>();
  return { ...original, useStore: () => ({ state: { ...original.initialState, pluginsSurface: "apps" }, dispatch: fixture.dispatch }) };
});
vi.mock("./McpServersPanel", () => ({ ClaudeMcpSwitch: () => null, McpServersPanel: () => null }));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({}) }));

import { initialState, reducer } from "@/state/store";
import { AddonsSettings } from "./AddonsSettings";
import { MarketplaceBody } from "./PluginsPanel";
import { sidebarToolItems } from "./Sidebar";

type Node = ReactElement<{ children?: ReactNode; onClick?: () => void; "data-marketplace-note"?: boolean }>;
function nodes(value: ReactNode): Node[] {
  return Children.toArray(value).flatMap((child) => {
    if (!isValidElement(child)) return [];
    const node = child as Node;
    return [node, ...nodes(node.props.children)];
  });
}
function capture(render: () => ReactNode) {
  let tree: ReactNode;
  function Capture() { tree = render(); return tree as ReactElement; }
  const html = renderToStaticMarkup(createElement(Capture));
  return { html, nodes: nodes(tree) };
}
const textOf = (node: Node) => Children.toArray(node.props.children).filter((child) => typeof child === "string").join("");

beforeEach(() => { vi.stubGlobal("window", {}); fixture.dispatch.mockReset(); });
afterEach(() => vi.unstubAllGlobals());

describe("Marketplace entry points", () => {
  it("is named in the sidebar Tools menu and opens Settings > Marketplace", () => {
    const item = sidebarToolItems(initialState, fixture.dispatch).find((row) => row.label === "Marketplace");
    expect(item).toBeDefined();
    item!.onSelect();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "toggleAppSettings", open: true, section: "marketplace" });
  });

  it("lands on the Marketplace after an earlier visit to MCP servers", () => {
    const visitedMcp = reducer(initialState, { type: "togglePlugins", open: true, surface: "mcp" });
    const closed = reducer(visitedMcp, { type: "togglePlugins", open: false });
    expect(reducer(closed, { type: "togglePlugins", open: true })).toMatchObject({ pluginsOpen: true, pluginsSurface: "apps" });
    expect(reducer(closed, { type: "togglePlugins", open: true, surface: "apps" })).toMatchObject({ pluginsSurface: "apps" });
  });

  it("shows the Marketplace with a line pointing to Add-ons", () => {
    const { html, nodes: tree } = capture(() => MarketplaceBody({ embedded: true, onOpenMcp: () => {} }));
    expect(html).toContain("Recommended for your business");
    expect(html).toContain("Add-ons that come with Atomic are in Settings &gt; Marketplace &gt; Add-ons.");
    const link = tree.find((node) => textOf(node) === "Open Add-ons")!;
    link.props.onClick!();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "toggleAppSettings", open: true, section: "addons" });
  });

  it("is linked from Settings > Add-ons", () => {
    const { html, nodes: tree } = capture(() => AddonsSettings());
    expect(html).toContain("Add-ons come with Atomic. To add tools made by other companies, use the MCP Marketplace.");
    const link = tree.find((node) => textOf(node) === "Browse the MCP Marketplace")!;
    link.props.onClick!();
    expect(fixture.dispatch).toHaveBeenLastCalledWith({ type: "toggleAppSettings", open: true, section: "marketplace" });
  });
});
