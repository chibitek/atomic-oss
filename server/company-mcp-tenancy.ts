// Chibitek's hosted MCP servers (Mochii and Nexus) on any company's computer.
//
// Every new Atomic install is seeded with both, and an existing install gets
// each once unless the person removed it (electron/chibitek-defaults.mjs).
// Each signs the person in through Stiki, and whose data comes back is decided
// by that signed-in identity, never by the URL:
//
//   - Mochii (mochii-mcp.example.invalid) finds the person's Mochii profile by
//     email and scopes every answer to that profile's own organization.
//   - Nexus (api.nexus.example.invalid) serves every organization with the Stiki
//     `nexus` grant from its own org-scoped space. An organization without the
//     grant is refused with HTTP 403 and JSON `{ code: "nexus_not_enabled",
//     error: "<a calm sentence for the person>" }`.
//
// So Atomic never sends an organization of its own: it connects as the person.
// What it does here is recognise these two servers (Atomic's Chibitek sign-in
// signs them in: server/chibitek-mcp-signin.ts) and turn Nexus's "not enabled" answer into a calm
// notice that is shown as-is, instead of a failure.

/** Kept equal to CHIBITEK_MCP_SERVERS in electron/chibitek-defaults.mjs
 * (company-mcp-tenancy.test.ts checks it). */
export const CHIBITEK_NEXUS_URL = "https://api.nexus.example.invalid/mcp";
export const CHIBITEK_MOCHII_URL = "https://mochii-mcp.example.invalid/api/mcp";

/** Nexus's code for "this organization cannot use Nexus yet". */
export const NEXUS_NOT_ENABLED_CODE = "nexus_not_enabled";
/** Nexus's own sentence, for when its answer carried none. */
export const NEXUS_NOT_ENABLED_FALLBACK = "Your organization's Nexus memory space is being set up. Please contact Chibitek and we'll finish turning it on for you.";

/** The URL a configured server reaches: a remote entry's own URL, or the
 * last URL argument of a local bridge (mcp-remote's `proxy.js <url>`). */
export function mcpServerTarget(server: unknown): string | undefined {
  if (!server || typeof server !== "object" || Array.isArray(server)) return undefined;
  const entry = server as { url?: unknown; args?: unknown };
  if (typeof entry.url === "string") return entry.url;
  if (Array.isArray(entry.args)) {
    const urls = entry.args.filter((arg): arg is string => typeof arg === "string" && /^https?:\/\//i.test(arg));
    return urls.at(-1);
  }
  return undefined;
}

function sameUrl(left: string | undefined, right: string): boolean {
  if (!left) return false;
  try {
    const a = new URL(left);
    const b = new URL(right);
    return a.host.toLowerCase() === b.host.toLowerCase() && a.pathname.replace(/\/+$/, "") === b.pathname.replace(/\/+$/, "");
  } catch {
    return false;
  }
}

export function isChibitekNexus(server: unknown): boolean {
  return sameUrl(mcpServerTarget(server), CHIBITEK_NEXUS_URL);
}

export function isChibitekMochii(server: unknown): boolean {
  return sameUrl(mcpServerTarget(server), CHIBITEK_MOCHII_URL);
}

/** The Chibitek MCP servers every platform starts with (the desktop seeds
 * and adds them, electron/chibitek-defaults.mjs; iOS shows them from the
 * generated ios/Sources/CompanionCore/FrontierModelDefaults.swift). */
export const CHIBITEK_DEFAULT_MCP_SERVERS = [
  { name: "mochii", label: "Mochii", url: CHIBITEK_MOCHII_URL },
  { name: "nexus", label: "Nexus", url: CHIBITEK_NEXUS_URL },
] as const;

export interface ChibitekMcpDefaultView {
  name: string;
  label: string;
  url: string;
  /** Some configured server reaches this URL (under any name). */
  configured: boolean;
  enabled: boolean;
  /** The server's own calm notice (Nexus not turned on yet), as-is. */
  unavailable?: string;
}

/** Where the default Chibitek MCP servers stand on this computer, for the
 * phone: names, public URLs and on/off only. Never a command, argument,
 * header or environment value of any server. */
export function chibitekMcpDefaultsView(
  servers: Record<string, unknown> | undefined,
  notices: Pick<McpAccessNotices, "get">,
): ChibitekMcpDefaultView[] {
  const entries = Object.entries(servers ?? {});
  return CHIBITEK_DEFAULT_MCP_SERVERS.map((server) => {
    const found = entries.find(([, entry]) => sameUrl(mcpServerTarget(entry), server.url));
    const enabled = Boolean(found) && (found![1] as { enabled?: unknown }).enabled !== false;
    const unavailable = found ? notices.get(found[0]) : undefined;
    return { name: server.name, label: server.label, url: server.url, configured: Boolean(found), enabled, ...(unavailable ? { unavailable } : {}) };
  });
}

const NOTICE_MAX = 300;

/** Nexus's calm "not enabled yet" sentence, when `text` (a response body, or
 * a bridge's output that quotes it) carries `code: "nexus_not_enabled"`.
 * Keyed off the code only; the sentence is shown as Nexus wrote it, on one
 * line and bounded. Nothing else from `text` is ever returned. */
export function nexusAccessNotice(text: string): string | undefined {
  if (!text.includes(NEXUS_NOT_ENABLED_CODE)) return undefined;
  for (const match of text.matchAll(/\{[^{}]*\}/g)) {
    let parsed: unknown;
    try { parsed = JSON.parse(match[0]); } catch { continue; }
    const body = parsed as { code?: unknown; error?: unknown };
    if (body.code !== NEXUS_NOT_ENABLED_CODE) continue;
    const message = typeof body.error === "string" ? body.error.replace(/\s+/g, " ").trim().slice(0, NOTICE_MAX) : "";
    return message || NEXUS_NOT_ENABLED_FALLBACK;
  }
  return /"code"\s*:\s*"nexus_not_enabled"/.test(text) ? NEXUS_NOT_ENABLED_FALLBACK : undefined;
}

/** What a server last told this computer about the person's access, by
 * server name: kept while Atomic runs, cleared by the next good connection.
 * A server with a notice is not mounted for bots, so a turn never waits on a
 * connection that is bound to be refused. */
export class McpAccessNotices {
  private readonly notices = new Map<string, string>();

  set(server: string, notice: string): void {
    this.notices.set(server, notice);
  }

  clear(server: string): void {
    this.notices.delete(server);
  }

  get(server: string): string | undefined {
    return this.notices.get(server);
  }

  /** The servers that may reach bots now. */
  without<T>(servers: Record<string, T>): Record<string, T> {
    return Object.fromEntries(Object.entries(servers).filter(([name]) => !this.notices.has(name)));
  }
}
