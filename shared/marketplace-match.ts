// Which Marketplace entries a person's words name: "QuickBooks", "qbo",
// "my Google calendar". Shared by the bots' marketplace_search tool (server)
// and the Marketplace page, so a card a bot shows and the page it opens
// agree about what matched. These lists, plus the accounts built into
// Atomic itself, are the whole Marketplace: community servers are never
// matched.
import { CLAUDE_ACCOUNT_CONNECTORS, type ClaudeAccountConnector } from "./claude-connectors.ts";
import { MCP_FEATURED, type McpFeaturedServer } from "./mcp-featured.ts";

/** "Google-Calendar!" -> "google calendar" */
export function normalizeServiceName(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}.]+/gu, " ").replace(/\s+/g, " ").trim();
}

/** Whether `term` names the entry with these names: a whole-word match
 * either way round, so "QuickBooks Online" finds "quickbooks" and "google"
 * finds "google calendar", while "box" never matches "dropbox". */
export function namesMatch(term: string, names: readonly string[]): boolean {
  const query = normalizeServiceName(term);
  if (query.length < 2) return false;
  const padded = ` ${query} `;
  return names.some((raw) => {
    const name = normalizeServiceName(raw);
    if (!name) return false;
    if (name === query) return true;
    if (padded.includes(` ${name} `)) return true;
    return query.length >= 3 && ` ${name} `.includes(padded);
  });
}

/** An account Atomic connects itself, in Settings > Accounts: no server to
 * add. Apple is this Mac's own Calendar, Reminders, Contacts and iCloud Drive
 * (server/apple-data.ts), so it exists on macOS only. */
export interface BuiltInAccount {
  provider: "apple";
  name: string;
  names: readonly string[];
  description: string;
  platform?: NodeJS.Platform;
}

export const BUILT_IN_ACCOUNTS: readonly BuiltInAccount[] = Object.freeze([
  {
    provider: "apple",
    name: "Apple (iCloud)",
    // No bare "calendar" or "contacts": those would also claim "Google Calendar".
    names: ["apple", "icloud", "icloud drive", "apple calendar", "apple reminders", "reminders", "apple contacts"],
    description: "This Mac's Calendar, Reminders, Contacts and iCloud Drive, read-only, through the accounts built into Atomic.",
    platform: "darwin",
  },
]);

export function accountMatches(term: string, platform: NodeJS.Platform): BuiltInAccount[] {
  return BUILT_IN_ACCOUNTS.filter((account) => (!account.platform || account.platform === platform) && namesMatch(term, account.names));
}

export function featuredMatches(term: string): McpFeaturedServer[] {
  return MCP_FEATURED.filter((server) => namesMatch(term, [server.id, server.name, ...(server.aliases ?? [])]));
}

/** A server saved in Settings > MCP servers, as much of it as naming needs. */
export interface AddedServer {
  name: string;
  url?: string;
  args?: readonly string[];
}

/** The Marketplace entry an added server already is, reached directly or
 * through the sign-in bridge. */
export function featuredForServer(server: AddedServer): McpFeaturedServer | undefined {
  const norm = (value: string) => value.replace(/\/+$/, "").toLowerCase();
  const addresses = new Set([server.url ?? "", ...(server.args ?? [])].map(norm));
  return MCP_FEATURED.find((entry) => addresses.has(norm(entry.url)));
}

/** Servers the person already added that `term` names, by the name they gave
 * it or the Marketplace entry it is. */
export function addedServerMatches<T extends AddedServer>(term: string, servers: readonly T[]): { server: T; label: string; featuredId?: string }[] {
  return servers.flatMap((server) => {
    const entry = featuredForServer(server);
    const names = [server.name, ...(entry ? [entry.id, entry.name, ...(entry.aliases ?? [])] : [])];
    return namesMatch(term, names) ? [{ server, label: entry?.name ?? server.name, ...(entry ? { featuredId: entry.id } : {}) }] : [];
  });
}

export function claudeConnectorMatches(term: string): ClaudeAccountConnector[] {
  return CLAUDE_ACCOUNT_CONNECTORS.filter((connector) => namesMatch(term, [connector.id, connector.name, ...connector.aliases]));
}
