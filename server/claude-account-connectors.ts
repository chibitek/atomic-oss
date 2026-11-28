// The connectors a person turned on in their Claude account (claude.ai >
// Settings > Connectors), as this machine's Claude Code CLI sees them for one
// signed-in Claude engine. They live in the account, not in any local file,
// so the MCP importer can never find them; the CLI fetches them at run time
// when it is signed in with a claude.ai login (its token carries the
// user:mcp_servers scope; an API key or an inference-only token does not) and
// when it is not launched with --strict-mcp-config. `claude mcp list` prints
// them as "claude.ai <Name>: <url> - <status>".

export type ClaudeConnectorState = "connected" | "needs-auth" | "failed";

export interface ClaudeAccountConnectorStatus {
  name: string;
  url: string;
  state: ClaudeConnectorState;
}

const LINE = /^claude\.ai (.+?): (https?:\/\/\S+)\s+-\s+(.+)$/;

/** The claude.ai entries of `claude mcp list` output; everything else (local
 * servers, plugins, the health-check banner) is not the account's. */
export function parseClaudeMcpList(output: string): ClaudeAccountConnectorStatus[] {
  const found: ClaudeAccountConnectorStatus[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const match = LINE.exec(raw.trim());
    if (!match) continue;
    const [, name, url, status] = match;
    const lower = status!.toLowerCase();
    const state: ClaudeConnectorState = lower.includes("connected") && !lower.includes("not connected")
      ? "connected"
      : lower.includes("auth") ? "needs-auth" : "failed";
    found.push({ name: name!.trim().slice(0, 120), url: url!.slice(0, 500), state });
  }
  return found;
}

const ANY_SERVER = /^(.+?): (.+) - (.+)$/;

/** The names of the other servers `claude mcp list` prints: this machine's
 * own Claude Code servers and plugins. A bot that gets its Claude account's
 * connectors without the app-wide switch is kept off these (Claude Code has
 * no flag that loads claude.ai connectors alone). */
export function parseClaudeMcpLocalNames(output: string): string[] {
  const found = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("claude.ai ")) continue;
    const match = ANY_SERVER.exec(line);
    if (!match || !/connected|failed|auth|pending/i.test(match[3]!)) continue;
    const name = match[1]!.trim();
    if (name && name.length <= 200) found.add(name);
  }
  return [...found];
}

/** Atomic Accounts owns these services when the bot has a grant for that
 * provider. Keep unrelated Claude connectors available. */
export const ACCOUNT_CONNECTOR_NAMES = {
  google: ["Gmail", "Google Calendar", "Google Drive"],
  microsoft: ["Microsoft 365", "Microsoft Outlook", "Outlook", "Outlook Calendar", "OneDrive"],
} as const;

export function accountConnectorNames(providers: readonly (keyof typeof ACCOUNT_CONNECTOR_NAMES)[], listed: readonly string[] = []): string[] {
  const names = providers.flatMap(provider => [...ACCOUNT_CONNECTOR_NAMES[provider]]);
  const normalize = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const covered = new Set(names.map(normalize));
  return [...new Set([...names, ...listed.filter(name => covered.has(normalize(name)))])];
}
