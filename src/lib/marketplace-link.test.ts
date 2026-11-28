import { describe, expect, it } from "vitest";
import { chatUrlTransform } from "@/components/ChatMarkdown";
import { feedbackDescriptionFrom, feedbackKindFrom } from "./feedback";
import { looksLikeMarketplaceLink, marketplaceLink, parseMarketplaceLink } from "./marketplace-link";
import { initialState, reducer } from "@/state/store";

describe("chibi://marketplace links", () => {
  it("parse to a search, and nothing else does", () => {
    expect(parseMarketplaceLink("chibi://marketplace?q=QuickBooks")).toEqual({ query: "QuickBooks" });
    expect(parseMarketplaceLink(marketplaceLink("Google Calendar"))).toEqual({ query: "Google Calendar" });
    expect(parseMarketplaceLink("chibi://marketplace?q=Granola&server=featured:granola")).toEqual({ query: "Granola", serverId: "featured:granola" });
    expect(parseMarketplaceLink("chibi://marketplace/evil?q=x")).toBeNull();
    expect(parseMarketplaceLink("https://marketplace.example.test/?q=x")).toBeNull();
    expect(looksLikeMarketplaceLink("CHIBI://marketplace")).toBe(true);
  });

  it("survive the chat URL allow-list so they render as a button, not a dead link", () => {
    expect(chatUrlTransform("chibi://marketplace?q=QuickBooks")).toBe("chibi://marketplace?q=QuickBooks");
  });

  it("open Settings > Marketplace with the search, re-applied on every click", () => {
    const once = reducer(initialState, { type: "openMarketplace", query: "QuickBooks", serverId: "claude:quickbooks" });
    expect(once).toMatchObject({ appSettingsOpen: true, appSettingsSection: "marketplace", marketplaceSearch: { query: "QuickBooks", serverId: "claude:quickbooks", nonce: 1 } });
    expect(reducer(once, { type: "openMarketplace", query: "QuickBooks" }).marketplaceSearch).toEqual({ query: "QuickBooks", nonce: 2 });
  });
});

describe("feedback prefill", () => {
  it("carries a starting description with the kind, and stays compatible with a bare kind", () => {
    expect(feedbackKindFrom("bug")).toBe("bug");
    expect(feedbackKindFrom({ kind: "idea", description: "Please add Zorblax." })).toBe("idea");
    expect(feedbackDescriptionFrom({ kind: "idea", description: "Please add Zorblax." })).toBe("Please add Zorblax.");
    expect(feedbackDescriptionFrom("idea")).toBe("");
  });
});
