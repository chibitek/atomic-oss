// The bots' Marketplace lookup (marketplace_search / open_marketplace):
// which entries a person's words name, that only official entries count (a
// vendor's own server Atomic connects, then its connector in the person's
// Claude account), and that community servers are never offered.
import { describe, expect, it } from "vitest";

import { accountMatches, claudeConnectorMatches, featuredMatches, namesMatch } from "../shared/marketplace-match.ts";
import { MCP_FEATURED } from "../shared/mcp-featured.ts";
import { CLAUDE_ACCOUNT_CONNECTORS } from "../shared/claude-connectors.ts";
import { RECOMMENDED_SERVICES, recommendedPath } from "../shared/marketplace-recommended.ts";
import { bestMarketplaceMatch, cleanMarketplaceQuery, marketplaceCard, marketplaceCardText, marketplaceSearchText, searchMarketplace } from "./marketplace-search.ts";
import { parseClaudeMcpList } from "./claude-account-connectors.ts";


describe("names", () => {
  it("matches whole words either way round, and aliases", () => {
    expect(namesMatch("QuickBooks Online", ["quickbooks"])).toBe(true);
    expect(namesMatch("qbo", ["quickbooks", "qbo"])).toBe(true);
    expect(namesMatch("google", ["google calendar"])).toBe(true);
    expect(namesMatch("box", ["dropbox"])).toBe(false);
    expect(namesMatch("x", ["xero"])).toBe(false);
    expect(featuredMatches("Jira").map((server) => server.id)).toEqual(["atlassian"]);
    expect(claudeConnectorMatches("my Outlook").map((connector) => connector.id)).toEqual(["microsoft-365"]);
    expect(claudeConnectorMatches("Intuit QuickBooks").map((connector) => connector.id)).toEqual(["quickbooks"]);
  });

  it("keeps the featured list to vendor endpoints and every id unique", () => {
    const ids = [...MCP_FEATURED.map((server) => server.id), ...CLAUDE_ACCOUNT_CONNECTORS.map((connector) => connector.id)];
    expect(new Set(MCP_FEATURED.map((server) => server.id)).size).toBe(MCP_FEATURED.length);
    expect(new Set(CLAUDE_ACCOUNT_CONNECTORS.map((connector) => connector.id)).size).toBe(CLAUDE_ACCOUNT_CONNECTORS.length);
    expect(ids).toContain("granola");
    expect(MCP_FEATURED.find((server) => server.id === "granola")?.url).toBe("https://mcp.granola.ai/mcp");
    expect(MCP_FEATURED.find((server) => server.id === "dropbox")?.url).toBe("https://mcp.dropbox.com/mcp");
    // QuickBooks answers 403 to clients Intuit has not approved: never featured
    expect(MCP_FEATURED.some((server) => /quickbooks|intuit/i.test(server.url))).toBe(false);
  });

  it("recommends the best path for each common service: direct, then Claude, then not yet", () => {
    const paths = Object.fromEntries(RECOMMENDED_SERVICES.map((service) => [service.name, recommendedPath(service).kind]));
    expect(paths).toMatchObject({ QuickBooks: "claude", Granola: "direct", Gmail: "claude", "Microsoft 365": "claude", HubSpot: "direct", Stripe: "direct", Notion: "direct" });
    for (const service of RECOMMENDED_SERVICES) expect(recommendedPath(service).kind).not.toBe("none");
  });
});

describe("searchMarketplace", () => {
  it("finds Suno as a direct official connector", () => {
    expect(featuredMatches("Suno music").map((server) => server.id)).toEqual(["suno"]);
    expect(bestMarketplaceMatch(searchMarketplace("Suno"))?.source).toBe("featured");
    expect(MCP_FEATURED.find((server) => server.id === "suno")?.url).toBe("https://api.suno.com/mcp");
  });

  it("offers QuickBooks through the Claude account and never a community server", () => {
    const result = searchMarketplace("QuickBooks");
    expect(result.matches.map((match) => [match.source, match.serverId])).toEqual([["claude", "claude:quickbooks"]]);
    expect(bestMarketplaceMatch(result)?.serverId).toBe("claude:quickbooks");
    expect(marketplaceCard(result)).toEqual({ query: "QuickBooks", name: "Intuit QuickBooks", serverId: "claude:quickbooks", source: "claude" });
    const text = marketplaceSearchText(result, { claudeEngine: false, claudeConnectorsOn: false });
    expect(text).toContain("this bot is on another engine, so a teammate on Claude would do this work");
    expect(text).toContain("the Marketplace page turns it on");
    expect(text).not.toMatch(/registry|caribooks/i);
    expect(text).toContain("never suggest a community or individual developer's server");
    expect(text).toContain("Do not suggest building anything");
  });

  it("offers Apple iCloud as an account built into Atomic, on a Mac only", () => {
    for (const query of ["iCloud", "connect my iCloud Drive", "Apple Calendar", "Reminders", "Apple Contacts"]) {
      expect(accountMatches(query, "darwin").map((account) => account.provider), query).toEqual(["apple"]);
    }
    // Bare "calendar" or "contacts" belongs to Google and Microsoft too
    expect(accountMatches("Google Calendar", "darwin")).toEqual([]);
    expect(accountMatches("Outlook contacts", "darwin")).toEqual([]);
    expect(accountMatches("iCloud", "win32")).toEqual([]);

    const mac = searchMarketplace("iCloud", "darwin");
    expect(marketplaceCard(mac)).toEqual({ query: "iCloud", name: "Apple (iCloud)", serverId: "account:apple", source: "account" });
    expect(marketplaceCardText(marketplaceCard(mac))).toBe("Connect Apple (iCloud): Settings > Accounts.");
    const text = marketplaceSearchText(mac, { claudeEngine: true, claudeConnectorsOn: true });
    expect(text).toContain("Built into Atomic, in Settings > Accounts");
    expect(text).toContain("server_id account:apple");
    expect(text).not.toContain("isn't available in the Marketplace yet");
    expect(text).toContain("Do not suggest building anything");

    expect(marketplaceCard(searchMarketplace("iCloud", "win32"))).toEqual({ query: "iCloud", name: "iCloud", source: "none" });
  });

  it("puts a vendor's own server first and keeps an explicit server_id", () => {
    expect(marketplaceCard(searchMarketplace("Granola"))).toEqual({ query: "Granola", name: "Granola", serverId: "featured:granola", source: "featured" });
    // Dropbox is both: the server Atomic connects directly wins
    const dropbox = searchMarketplace("Dropbox");
    expect(marketplaceCard(dropbox).serverId).toBe("featured:dropbox");
    expect(marketplaceCard(dropbox, "claude:dropbox").serverId).toBe("claude:dropbox");
    expect(marketplaceCard(dropbox, "com.caribooks/quickbooks").serverId).toBe("featured:dropbox");
  });

  it("puts a server the person already added first, and says what it still needs", () => {
    const looki = { name: "looki", args: ["-y", "mcp-remote@0.14.3", "https://open.looki.ai/mcp"], access: "not-allowed" as const };
    const result = searchMarketplace("Looki", "darwin", [looki]);
    // it is the Marketplace's Looki, so that entry is not offered a second time
    expect(result.matches.map((match) => match.serverId)).toEqual(["added:looki"]);
    const card = marketplaceCard(result);
    expect(card).toEqual({ query: "Looki", name: "Looki", serverId: "added:looki", source: "added" });
    expect(marketplaceCardText(card)).toContain("already added");
    const text = marketplaceSearchText(result, { claudeEngine: true, claudeConnectorsOn: true });
    expect(text).toContain("not allowed to use it yet");
    expect(text).toContain("Only the person can turn it on or allow it");
    expect(text).not.toContain("isn't available in the Marketplace yet");

    const ready = marketplaceSearchText(searchMarketplace("Looki", "darwin", [{ ...looki, access: "ready" }]), { claudeEngine: true, claudeConnectorsOn: true });
    expect(ready).toContain("Use its tools");
    expect(marketplaceSearchText(searchMarketplace("Looki", "darwin", [{ ...looki, access: "off" }]), { claudeEngine: true, claudeConnectorsOn: true })).toContain("switched off");
  });

  it("finds an added server by the name the person gave it, listed or not", () => {
    const own = { name: "acme-wiki", url: "https://mcp.acme.example/mcp", access: "ready" as const };
    expect(marketplaceCard(searchMarketplace("Acme Wiki", "darwin", [own]))).toEqual({ query: "Acme Wiki", name: "acme-wiki", serverId: "added:acme-wiki", source: "added" });
    // a renamed Marketplace server is still found by its real name
    expect(marketplaceCard(searchMarketplace("Jira", "darwin", [{ name: "work", url: "https://mcp.atlassian.com/v2/mcp/", access: "ready" }]))).toEqual({ query: "Jira", name: "Atlassian", serverId: "added:work", source: "added" });
    expect(marketplaceCard(searchMarketplace("QuickBooks", "darwin", [own])).source).toBe("claude");
  });

  it("says nothing matches, offers the idea and never suggests building", () => {
    const result = searchMarketplace("Zorblax CRM");
    expect(result.matches).toEqual([]);
    const card = marketplaceCard(result);
    expect(card).toEqual({ query: "Zorblax CRM", name: "Zorblax CRM", source: "none" });
    expect(marketplaceCardText(card)).toBe("Zorblax CRM isn't available in the Marketplace yet. You can send it to Chibitek as an idea.");
    const text = marketplaceSearchText(result, { claudeEngine: true, claudeConnectorsOn: true });
    expect(text).toContain("isn't available in the Marketplace yet");
    expect(text).toContain("as an idea");
    expect(text).toContain("does not prohibit an official custom connector");
    expect(text).toContain("Verify the official HTTPS address");
    expect(text).toContain("explicitly asks you to add");
    expect(text).toContain("leave optional token/header fields blank");
    expect(text).toContain("Respect organization restrictions, bot access, and approvals");
    expect(text).toContain("Do not suggest building anything");
  });

  it("bounds the query", () => {
    expect(cleanMarketplaceQuery("  Quick\n Books  ")).toBe("Quick Books");
    expect(cleanMarketplaceQuery(42)).toBe("");
    expect(cleanMarketplaceQuery("x".repeat(200))).toHaveLength(80);
  });
});

describe("parseClaudeMcpList", () => {
  it("reads only the claude.ai account connectors, with their state", () => {
    const output = [
      "Checking MCP server health…",
      "",
      "claude.ai Intuit QuickBooks: https://ai-inc.quickbooks.intuit.com/v1/mcp - ✔ Connected",
      "claude.ai Zoom for Claude: https://mcp.zoom.us/mcp/zoom/streamable - ! Needs authentication",
      "claude.ai Broken: https://broken.example.test/mcp - ✘ Failed to connect",
      "plugin:vercel:vercel: https://mcp.vercel.com (HTTP) - ! Needs authentication",
      "github: npx -y @modelcontextprotocol/server-github - ✔ Connected",
    ].join("\n");
    expect(parseClaudeMcpList(output)).toEqual([
      { name: "Intuit QuickBooks", url: "https://ai-inc.quickbooks.intuit.com/v1/mcp", state: "connected" },
      { name: "Zoom for Claude", url: "https://mcp.zoom.us/mcp/zoom/streamable", state: "needs-auth" },
      { name: "Broken", url: "https://broken.example.test/mcp", state: "failed" },
    ]);
    expect(parseClaudeMcpList("")).toEqual([]);
  });
});
