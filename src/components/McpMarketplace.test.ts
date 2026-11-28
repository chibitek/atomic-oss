import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale } from "@/lib/i18n";
import { MCP_FEATURED } from "../../shared/mcp-featured";
import { RECOMMENDED_SERVICES, recommendedPath } from "../../shared/marketplace-recommended";
import { addMarketplaceServer, alreadyAddedName, FeaturedCard, McpMarketplace } from "./McpMarketplace";

afterEach(() => {
  setLocale("en");
  vi.restoreAllMocks();
});

const noop = () => {};
const pending = () => vi.fn(() => new Promise(noop)) as never;

describe("MCP Marketplace", () => {
  it("renders every featured server with its bundled brand icon and a big Add button", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).toContain("Featured");
    for (const server of MCP_FEATURED) {
      expect(html).toContain(`src="/mcp-icons/${server.id}.svg"`);
      expect(html).toContain(`aria-label="Add ${server.name}"`);
    }
    expect(html).toContain('placeholder="Search apps, like QuickBooks or Slack"');
    expect(html).toContain("Productivity");
  });

  it("offers only official servers: no MCP Registry search, and says why", () => {
    const html = renderToStaticMarkup(createElement(McpMarketplace, { query: "", onQueryChange: noop, onOpenMcp: noop, request: pending() }));
    expect(html).not.toContain("MCP Registry");
    expect(html).not.toContain("Runs locally");
    expect(html).toContain("Servers made by other people aren&#x27;t listed");
    expect(html).toContain(">MCP servers</button>");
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
    expect(alreadyAddedName(configured, { urls: ["https://mcp.linear.app/mcp"], packages: [] })).toBe("linear");
    expect(alreadyAddedName(configured, { urls: ["https://mcp.notion.com/mcp"], packages: [] })).toBe("notion");
    expect(alreadyAddedName(configured, { urls: ["https://mcp.stripe.com"], packages: [] })).toBeUndefined();
  });

  it("shows an added card as switched off with a way to test and turn it on", () => {
    const featured = renderToStaticMarkup(createElement(FeaturedCard, {
      server: MCP_FEATURED[0]!, state: { phase: "added", name: "github" }, onAdd: noop, onOpenMcp: noop,
    }));
    expect(featured).toContain("Added, switched off");
    expect(featured).toContain("Test and turn on");
    expect(featured).not.toContain('aria-label="Add GitHub"');
  });
});
