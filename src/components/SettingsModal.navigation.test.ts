// Settings is a few top-level items with tabs. Old deep links land on the
// tab that took over their section, and the Marketplace lives in Settings.
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import type { AppSettingsSection } from "@/state/store";

const fixture = vi.hoisted(() => ({ section: "general" as AppSettingsSection }));
vi.mock("./DesktopCapabilities", () => ({ useDesktopCapabilities: () => ({ capabilities: {} }) }));
vi.mock("@/state/store", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/state/store")>(),
  api: vi.fn(() => new Promise(() => {})),
  useStore: () => ({ state: { appSettingsSection: fixture.section, bots: [], instances: [] }, dispatch: vi.fn() }),
}));
vi.mock("./McpServersPanel", () => ({ ClaudeMcpSwitch: () => null, McpServersPanel: () => createElement("div", null, "MCP_SERVERS_MARKER") }));
vi.mock("./LocalComputerSection", () => ({ LocalComputerSection: () => null }));
vi.mock("./ApiKeys", () => ({ ApiKeyRow: () => null, ProviderKeyRows: () => null, VpsConnection: () => null }));
vi.mock("./Repos", () => ({ ReposSettings: () => null }));
vi.mock("./AddonsSettings", () => ({ AddonsSettings: () => createElement("div", null, "ADDONS_MARKER") }));

import { SettingsModal } from "./SettingsModal";

beforeEach(() => {
  vi.stubGlobal("window", {});
  vi.stubGlobal("document", { documentElement: { dataset: {} } });
  setLocale("en");
});
afterEach(() => vi.unstubAllGlobals());

const render = (section: AppSettingsSection) => {
  fixture.section = section;
  return renderToStaticMarkup(createElement(SettingsModal));
};
const selectedTab = (html: string) => html.match(/role="tab"[^>]*aria-selected="true"[^>]*>([^<]*)</)?.[1];

describe("Settings navigation", () => {
  it("lists the eight items with Marketplace second", () => {
    const groups = [...render("general").matchAll(/data-settings-group="([^"]+)"/g)].map((match) => match[1]);
    expect(groups[0]).toBe("general");
    expect(groups[1]).toBe("marketplace");
    expect(groups.at(-1)).toBe("experimental");
  });

  it("shows the Marketplace in Settings with its tabs and the tour anchor", () => {
    const html = render("marketplace");
    expect(selectedTab(html)).toBe("Discover");
    for (const label of ["Discover", "MCP servers", "Add-ons"]) expect(html).toContain(`>${label}</button>`);
    expect(html).not.toContain(">Connected apps</button>");
    expect(html).toContain('data-tour="apps-panel"');
    expect(html).toContain("Recommended for your business");
  });

  it.each([
    ["addons", "Add-ons", "ADDONS_MARKER"],
    ["mcpServers", "MCP servers", "MCP_SERVERS_MARKER"],
  ] as const)("opens %s as a Marketplace tab", (section, tab, marker) => {
    const html = render(section);
    expect(selectedTab(html)).toBe(tab);
    expect(html).toContain(marker);
  });

  it.each([
    ["connections", "API keys"],
    ["engineTiers", "Classes &amp; failover"],
    ["accounts", "Google &amp; Microsoft"],
    ["setup", "Setup"],
    ["appearance", "Appearance"],
    ["remote", "Remote access"],
    ["computer", "Computers"],
    ["repos", "Repos"],
    ["clipboard", "Clipboard"],
  ] as const)("lands an old %s link on its new tab", (section, tab) => {
    expect(selectedTab(render(section))).toBe(tab);
  });

  it("keeps Private Bot an item of its own, with the Vault beside it", () => {
    const html = render("personalBot");
    expect(selectedTab(html)).toBe("Private Bot");
    for (const label of ["Vault", "Private Bot"]) expect(html).toContain(`>${label}</button>`);
    expect(selectedTab(render("vault"))).toBe("Vault");
  });

  it("groups the compact picker by item for narrow windows", () => {
    const html = render("general");
    expect(html).toContain('<optgroup label="Marketplace">');
    expect(html).toContain('<option value="addons">Add-ons</option>');
    expect(html).toContain('<option value="setup">Setup</option>');
  });
});
