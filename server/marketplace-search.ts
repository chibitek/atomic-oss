// What the bots' marketplace_search and open_marketplace tools look up
// (agents-catalog.ts). Only four kinds of entry count as available:
//   added     a server the person already added in Settings > MCP servers,
//             with whether this bot may use it; only the person can change that
//   account   an account built into Atomic (Settings > Accounts), such as
//             this Mac's Apple Calendar, Reminders, Contacts and iCloud Drive
//   featured  an official, vendor-run server Atomic connects directly
//             (shared/mcp-featured.ts, each URL checked)
//   claude    the vendor's official connector in the person's Claude account
//             (shared/claude-connectors.ts), used by bots on the Claude engine
// Community and individual-developer servers are never offered: Atomic cannot
// tell where they send the person's data.
import { CLAUDE_CONNECTORS_URL } from "../shared/claude-connectors.ts";
import { accountMatches, addedServerMatches, type AddedServer, claudeConnectorMatches, featuredMatches } from "../shared/marketplace-match.ts";
import { listMcpServers } from "./mcp-registry.ts";
import { connectionsFor } from "./personal-bot.ts";
import type { MarketplaceCardData, MarketplaceSource } from "../shared/wire.ts";

export interface MarketplaceMatch {
  /** added:<server name>, account:<provider>, featured:<id> or claude:<id> */
  serverId: string;
  name: string;
  description: string;
  source: Exclude<MarketplaceSource, "none">;
  /** Added servers only: how the server stands for the bot that asked. */
  access?: AddedAccess;
}

/** ready: this bot mounts it. not-allowed: on, but not in this bot's list.
 * off: switched off for every bot. */
export type AddedAccess = "ready" | "not-allowed" | "off";

export interface AddedService extends AddedServer {
  access: AddedAccess;
}

const ADDED_ACCESS: Record<AddedAccess, string> = {
  ready: "on, and you may use it",
  "not-allowed": "on, but you are not allowed to use it yet",
  off: "switched off",
};

export interface MarketplaceSearchResult {
  query: string;
  matches: MarketplaceMatch[];
}

export const MARKETPLACE_QUERY_MAX = 80;

export function cleanMarketplaceQuery(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MARKETPLACE_QUERY_MAX) : "";
}

export function searchMarketplace(query: string, platform: NodeJS.Platform = process.platform, addedServices: readonly AddedService[] = []): MarketplaceSearchResult {
  const added = addedServerMatches(query, addedServices);
  const addedIds = new Set(added.map((match) => match.featuredId));
  return {
    query,
    matches: [
      ...added.map(({ server, label }) => ({
        serverId: `added:${server.name}`, name: label, description: ADDED_ACCESS[server.access], source: "added" as const, access: server.access,
      })),
      ...accountMatches(query, platform).map((account) => ({
        serverId: `account:${account.provider}`, name: account.name, description: account.description, source: "account" as const,
      })),
      ...featuredMatches(query).filter((server) => !addedIds.has(server.id)).map((server) => ({
        serverId: `featured:${server.id}`, name: server.name, description: server.description, source: "featured" as const,
      })),
      ...claudeConnectorMatches(query).map((connector) => ({
        serverId: `claude:${connector.id}`, name: connector.name, description: connector.description, source: "claude" as const,
      })),
    ],
  };
}

/** The entry a card should show: a server the person already added first,
 * then an account built into Atomic, then a
 * vendor's own server Atomic connects directly, then the person's Claude
 * account. */
export function bestMarketplaceMatch(result: MarketplaceSearchResult, serverId?: string): MarketplaceMatch | undefined {
  if (serverId) {
    const named = result.matches.find((match) => match.serverId === serverId);
    if (named) return named;
  }
  for (const source of ["added", "account", "featured", "claude"] as const) {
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
  const added = result.matches.filter((match) => match.source === "added");
  if (added.length) {
    lines.push("Already added to Atomic by the person, in Settings > MCP servers:");
    for (const match of added) lines.push(`- ${match.name} (server_id ${match.serverId}): ${match.description}.`);
  }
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
  } else if (bestMarketplaceMatch(result)?.access === "ready") {
    lines.push("Use its tools for the request. If you do not have them in this turn, say so plainly, ask the person to send the message again, and call open_marketplace with its server_id so they can check its sign-in.");
  } else if (added.length) {
    lines.push("Call open_marketplace with its server_id: the card lets the person allow it. Only the person can turn it on or allow it, so never change it yourself. Say in one or two plain sentences that it is already added and what is missing, and ask them to send the message again afterwards.");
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
  if (card.source === "added") return `${card.name} is already added. To let this bot use it, open the bot's settings on your computer, then Access > MCP servers.`;
  if (card.source === "account") return `Connect ${card.name}: Settings > Accounts.`;
  if (card.source === "claude") return `Connect ${card.name} through your Claude account: Settings > Marketplace.`;
  return `Connect ${card.name}: Settings > Marketplace.`;
}

/** What open_marketplace tells the bot once its card is in the conversation. */
export function marketplaceOpenedText(card: MarketplaceCardData): string {
  return card.source === "none"
    ? `A card now offers to send "${card.query}" to Chibitek as an idea. This means it is not listed, not that an official custom connector is prohibited. Follow the connection policy: verify the vendor's official HTTPS connector and, when explicitly asked, add and test it through authorized settings tools or computer controls. Leave optional token/header fields blank and respect sign-in, organization restrictions, bot access, and approvals. If no official connector can be verified, offer the idea card and stop. Do not suggest building anything.`
    : card.source === "added"
      ? `A card for ${card.name} is saved in this turn. On the computer it lets the person allow ${card.name} for you with one button, or shows what else is missing. On iPhone it says where to do that on the computer. You cannot allow it yourself. Point to the card without claiming the person can see it, and ask them to send the message again afterwards.`
      : `A Marketplace card for ${card.name} is saved in this turn. Point to it without claiming the person can see it. On iPhone, Marketplace opens settings for the connected computer; built-in account setup still needs the computer. If the card is not visible, offer [Open the Marketplace](chibi://marketplace?q=${encodeURIComponent(card.query)}). Saving a card does not verify rendering, sign-in or tool access.`;
}

/** The person's own servers a bot may hear about: those on its side of the
 * Personal line and approved by the organisation, with how each stands. */
export function addedServicesFor(
  bot: { personal?: unknown; mcpServers?: readonly string[] },
  configured: Record<string, unknown> | undefined,
  personal: readonly string[],
  approved: (name: string, url?: string) => boolean,
): AddedService[] {
  const servers = listMcpServers(configured);
  const mine = new Set(connectionsFor(bot, servers.map((server) => server.name), personal));
  return servers
    .filter((server) => mine.has(server.name) && approved(server.name, "url" in server ? server.url : undefined))
    .map((server) => ({
      name: server.name,
      ...("url" in server ? { url: server.url } : { args: server.args }),
      access: !server.enabled ? "off" : bot.mcpServers && !bot.mcpServers.includes(server.name) ? "not-allowed" : "ready",
    }));
}
