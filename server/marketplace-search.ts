// What the bots' marketplace_search and open_marketplace tools look up
// (agents-catalog.ts). Only three kinds of entry count as available:
//   account   an account built into Atomic (Settings > Accounts), such as
//             this Mac's Apple Calendar, Reminders, Contacts and iCloud Drive
//   featured  an official, vendor-run server Atomic connects directly
//             (shared/mcp-featured.ts, each URL checked)
//   claude    the vendor's official connector in the person's Claude account
//             (shared/claude-connectors.ts), used by bots on the Claude engine
// Community and individual-developer servers are never offered: Atomic cannot
// tell where they send the person's data.
import { CLAUDE_CONNECTORS_URL } from "../shared/claude-connectors.ts";
import { accountMatches, claudeConnectorMatches, featuredMatches } from "../shared/marketplace-match.ts";
import type { MarketplaceCardData, MarketplaceSource } from "../shared/wire.ts";

export interface MarketplaceMatch {
  /** account:<provider>, featured:<id> or claude:<id> */
  serverId: string;
  name: string;
  description: string;
  source: Exclude<MarketplaceSource, "none">;
}

export interface MarketplaceSearchResult {
  query: string;
  matches: MarketplaceMatch[];
}

export const MARKETPLACE_QUERY_MAX = 80;

export function cleanMarketplaceQuery(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MARKETPLACE_QUERY_MAX) : "";
}

export function searchMarketplace(query: string, platform: NodeJS.Platform = process.platform): MarketplaceSearchResult {
  return {
    query,
    matches: [
      ...accountMatches(query, platform).map((account) => ({
        serverId: `account:${account.provider}`, name: account.name, description: account.description, source: "account" as const,
      })),
      ...featuredMatches(query).map((server) => ({
        serverId: `featured:${server.id}`, name: server.name, description: server.description, source: "featured" as const,
      })),
      ...claudeConnectorMatches(query).map((connector) => ({
        serverId: `claude:${connector.id}`, name: connector.name, description: connector.description, source: "claude" as const,
      })),
    ],
  };
}

/** The entry a card should show: an account built into Atomic first, then a
 * vendor's own server Atomic connects directly, then the person's Claude
 * account. */
export function bestMarketplaceMatch(result: MarketplaceSearchResult, serverId?: string): MarketplaceMatch | undefined {
  if (serverId) {
    const named = result.matches.find((match) => match.serverId === serverId);
    if (named) return named;
  }
  for (const source of ["account", "featured", "claude"] as const) {
    const match = result.matches.find((entry) => entry.source === source);
    if (match) return match;
  }
  return undefined;
}

/** What marketplace_search tells the bot. Plain, and short enough to read. */
export function marketplaceSearchText(result: MarketplaceSearchResult, opts: { claudeEngine: boolean; claudeConnectorsOn: boolean }): string {
  const lines: string[] = [];
  const accounts = result.matches.filter((match) => match.source === "account");
  const featured = result.matches.filter((match) => match.source === "featured");
  const claude = result.matches.filter((match) => match.source === "claude");
  if (accounts.length) {
    lines.push("Built into Atomic, in Settings > Accounts (no server to add; the person turns on each part there, then allows the account for a bot under Access, and list_accounts shows it):");
    for (const match of accounts) lines.push(`- ${match.name} (server_id ${match.serverId}): ${match.description}`);
  }
  if (featured.length) {
    lines.push("Official, ready in the Marketplace:");
    for (const match of featured) lines.push(`- ${match.name} (server_id ${match.serverId}): ${match.description}`);
  }
  if (claude.length) {
    lines.push(`Official, through the person's Claude account (turned on at ${CLAUDE_CONNECTORS_URL}, then used by bots on the Claude engine${opts.claudeEngine ? ", which this bot uses" : "; this bot is on another engine, so a teammate on Claude would do this work"}; Atomic's switch for Claude account apps is ${opts.claudeConnectorsOn ? "on" : "off, and the Marketplace page turns it on"}):`);
    for (const match of claude) lines.push(`- ${match.name} (server_id ${match.serverId}): ${match.description}`);
  }
  if (!result.matches.length) {
    lines.push(`Nothing in the Marketplace matches "${result.query}". This connection isn't available in the Marketplace yet, but that does not prohibit an official custom connector. Verify the official HTTPS address against the vendor's documentation. If the person explicitly asks you to add that verified connector, use authorized settings tools or computer controls, leave optional token/header fields blank, complete the normal sign-in, and test it. Respect organization restrictions, bot access, and approvals. If no official connector can be verified, call open_marketplace so they can send it to Chibitek as an idea, then stop. Do not suggest building anything, and never suggest a community or individual developer's server.`);
  } else {
    lines.push("Call open_marketplace with the best server_id so the person gets a button to connect it, and answer in one or two plain sentences. Do not suggest building anything, never suggest a community or individual developer's server, and never ask for keys in chat.");
  }
  return lines.join("\n");
}

/** The card open_marketplace posts. No match still makes a card: it offers
 * to send the request to Chibitek as an idea. */
export function marketplaceCard(result: MarketplaceSearchResult, serverId?: string): MarketplaceCardData {
  const match = bestMarketplaceMatch(result, serverId);
  if (!match) return { query: result.query, name: result.query, source: "none" };
  return { query: result.query, name: match.name, serverId: match.serverId, source: match.source };
}

/** The card's words for transcripts, exports and engines that read history. */
export function marketplaceCardText(card: MarketplaceCardData): string {
  if (card.source === "none") return `${card.name} isn't available in the Marketplace yet. You can send it to Chibitek as an idea.`;
  if (card.source === "account") return `Connect ${card.name}: Settings > Accounts.`;
  if (card.source === "claude") return `Connect ${card.name} through your Claude account: Settings > Marketplace.`;
  return `Connect ${card.name}: Settings > Marketplace.`;
}
