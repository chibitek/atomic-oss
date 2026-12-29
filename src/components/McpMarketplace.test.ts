import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { CHIEOS_MCP_SERVERS, MCP_FEATURED } from "../../shared/mcp-featured";
import { RECOMMENDED_SERVICES, recommendedPath } from "../../shared/marketplace-recommended";
// Reads the store; ServiceAccess.test.ts covers it.
vi.mock("./ServiceBotPicker", () => ({ ServiceBotPicker: () => null }));

import { addMarketplaceServer, alreadyAdded, connectMarketplaceServer, FeaturedCard, McpMarketplace, type ServerLink } from "./McpMarketplace";
import { RegistryCard } from "./MarketplaceRegistry";

afterEach(() => {
  setLocale("en");
  vi.restoreAllMocks();
});

const noop = () => {};
const pending = () => vi.fn(() => new Promise(noop)) as never;

describe("MCP Marketplace", () => {
  it("shows a long featured server name in full on its card", () => {
    const html = renderToStaticMarkup(createElement(FeaturedCard, {
      server: { ...MCP_FEATURED[0]!, name: "chibitek-mochii-production-workspace-mcp-server-for-administrators" }, state: { phase: "idle" }, onAdd: noop, onConnect: noop, onOpenMcp: noop,
    }));
    const name = html.match(/<div class="([^"]*)" data-mcp-name="[^"]*">([^<]*)<\/div>/);
    expect(name?.[2]).toBe("chibitek-mochii-production-workspace-mcp-server-for-administrators");
    expect(name?.[1]).toContain("wrap-anywhere");
    expect(name?.[1]).not.toContain("truncate");
  });

  it("renders every featured server with its bundled brand icon and a big Add button", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).toContain("Featured");
    for (const server of MCP_FEATURED) {
      expect(html).toContain(`src="/mcp-icons/${server.id}.svg"`);
      expect(html).toContain(`aria-label="Add ${server.name}"`);
    }
    expect(html).toContain('placeholder="Search any app or tool, like QuickBooks or Slack"');
    expect(html).toContain("Productivity");
  });

  it("offers featured servers plus public MCP Registry browsing, labelled Official and Community", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).toContain("All MCP servers");
    expect(html).toContain("registry.modelcontextprotocol.io");
    expect(html).toContain("Featured servers are run by the companies behind each app.");
    expect(html).toContain(">MCP servers</button>");
    const card = renderToStaticMarkup(createElement(RegistryCard, {
      server: {
        id: "io.github.acme/files", name: "io.github.acme/files", title: "Acme Files", description: "Files.", publisher: "acme",
        version: "1.0.0", remotes: [], packages: [{ registryType: "npm", identifier: "@acme/files-mcp" }],
        official: false, install: "npm", inputs: [],
      },
      state: { phase: "idle" }, onAdd: noop, onConnect: noop, onOpenMcp: noop, onFormChange: noop, onFormSubmit: noop, onFormCancel: noop,
    }));
    expect(card).toContain("Community");
    expect(card).toContain("Runs locally");
  });

  it("recommends only what is available, with QuickBooks through the Claude account", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).toContain("Recommended for your business");
    expect(html).not.toContain("Not available yet");
    expect(html).not.toContain('data-path="none"');
    expect(html).toMatch(/QuickBooks<\/div><div[^>]*>Through your Claude account/);
    expect(RECOMMENDED_SERVICES.every((service) => recommendedPath(service).kind !== "none")).toBe(true);
  });

  it("answers a search with the official match, or that it isn't available yet", () => {
    const quickbooks = renderToStaticMarkup(createElement(McpMarketplace, { query: "QuickBooks", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(quickbooks).toContain("Best match for “QuickBooks”");
    expect(quickbooks).toContain('data-connector="quickbooks"');
    const unknown = renderToStaticMarkup(createElement(McpMarketplace, { query: "Zorblax CRM", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(unknown).toContain("“Zorblax CRM” isn&#x27;t available in the Marketplace yet.");
    expect(unknown).toContain('aria-label="Suggest Zorblax CRM to Chibitek"');
  });

  it("adds a featured server through /api/mcp/registry/add", async () => {
    const request = vi.fn(async () => ({ added: "linear" }));
    await expect(addMarketplaceServer("featured:linear", request as never)).resolves.toEqual({ kind: "added", name: "linear" });
    expect(request).toHaveBeenCalledWith("/api/mcp/registry/add", { method: "POST", body: JSON.stringify({ id: "featured:linear" }) });
    await addMarketplaceServer("featured:linear", request as never, true);
    expect(request).toHaveBeenLastCalledWith("/api/mcp/registry/add", { method: "POST", body: JSON.stringify({ id: "featured:linear", overrideThreatScan: true }) });
    const failing = vi.fn(async () => { throw new Error("Only official Marketplace servers can be added here."); });
    await expect(addMarketplaceServer("x", failing as never)).resolves.toEqual({ kind: "error", error: "Only official Marketplace servers can be added here." });
  });

  it("recognises a server that is already configured, directly or through the sign-in bridge", () => {
    const configured = [
      { name: "linear", args: ["-y", "mcp-remote@0.14.3", "https://mcp.linear.app/mcp"] },
      { name: "notion", url: "https://mcp.notion.com/mcp/" },
    ];
    expect(alreadyAdded(configured, { urls: ["https://mcp.linear.app/mcp"], packages: [] })?.name).toBe("linear");
    expect(alreadyAdded(configured, { urls: ["https://mcp.notion.com/mcp"], packages: [] })?.name).toBe("notion");
    expect(alreadyAdded(configured, { urls: ["https://mcp.stripe.com"], packages: [] })).toBeUndefined();
  });

  it("lists the registry before anything is typed, and every chieOS app on its own shelf", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).toContain("Searching the registry");
    const shelf = html.slice(html.indexOf('data-testid="marketplace-chieos"'), html.indexOf('data-testid="marketplace-recommended"'));
    for (const server of CHIEOS_MCP_SERVERS) expect(shelf).toContain(`aria-label="Add ${server.name}"`);
    expect(html.split('aria-label="Add Mochii"')).toHaveLength(2);
  });

  const card = (link: ServerLink) => renderToStaticMarkup(createElement(FeaturedCard, {
    server: MCP_FEATURED.find((item) => item.id === "github")!, state: { phase: "added", name: "github", link }, onAdd: noop, onConnect: noop, onOpenMcp: noop,
  }));

  it("shows an added card as connecting, connected, or off with the reason and a way to try again", () => {
    expect(card({ state: "connecting" })).toContain("Connecting");
    expect(card({ state: "on", tools: 12 })).toContain("Connected, 12 tools");
    const off = card({ state: "off", error: "Connection test was cancelled." });
    expect(off).toContain("Added, switched off");
    expect(off).toContain('aria-label="Connect GitHub"');
    expect(off).toContain("Connection test was cancelled.");
    expect(off).not.toContain('aria-label="Add GitHub"');
  });

  it("switches a server on once it answers, and leaves one that does not off", async () => {
    const request = vi.fn(async (path: string) => (path.endsWith("/test") ? { ok: true, tools: [{}, {}] } : {}));
    await expect(connectMarketplaceServer("linear", request as never)).resolves.toEqual({ state: "on", tools: 2 });
    expect(request.mock.calls.map((call) => call[0])).toEqual(["/api/mcp/servers/linear/test", "/api/mcp/servers/linear"]);
    expect(request).toHaveBeenLastCalledWith("/api/mcp/servers/linear", { method: "PATCH", body: JSON.stringify({ enabled: true }) });

    const refused = vi.fn(async () => ({ ok: false, error: "The server did not answer in time." }));
    await expect(connectMarketplaceServer("linear", refused as never)).resolves.toEqual({ state: "off", error: "The server did not answer in time." });
    expect(refused).toHaveBeenCalledTimes(1);

    const threatScan = { verdict: "block", target: "x", findings: [] };
    const blocked = vi.fn(async (path: string) => (path.endsWith("/test") ? { ok: true, tools: [], threatScan } : {}));
    await expect(connectMarketplaceServer("linear", blocked as never)).resolves.toEqual({ state: "off", threatScan });
    expect(blocked).toHaveBeenCalledTimes(1);
    await expect(connectMarketplaceServer("linear", blocked as never, true)).resolves.toMatchObject({ state: "on" });
  });
});
