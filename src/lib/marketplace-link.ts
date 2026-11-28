// chibi://marketplace?q=QuickBooks: the link a bot without the
// open_marketplace tool writes under the connect rule
// (server/system-prompt.ts CONNECT_POLICY_PROMPT). Chat renders it as a
// button that opens Settings > Marketplace with the search filled in; it is
// never handed to the shell.

const PREFIX = "chibi://marketplace";

export interface MarketplaceLink {
  query: string;
  serverId?: string;
}

export function looksLikeMarketplaceLink(value: string): boolean {
  return value.trim().toLowerCase().startsWith(PREFIX);
}

/** The search a marketplace link asks for, or null for anything else. */
export function parseMarketplaceLink(value: string): MarketplaceLink | null {
  if (!looksLikeMarketplaceLink(value)) return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.hostname.toLowerCase() !== "marketplace" || (url.pathname && url.pathname !== "/")) return null;
  const query = (url.searchParams.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  const serverId = (url.searchParams.get("server") ?? "").trim().slice(0, 300);
  return { query, ...(serverId ? { serverId } : {}) };
}

export function marketplaceLink(query: string): string {
  return `${PREFIX}?q=${encodeURIComponent(query)}`;
}
