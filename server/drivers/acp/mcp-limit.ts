// An agent that caps the MCP servers of one session refuses the whole session
// when it is sent more. Hermes' gateway answers session/new and session/load
// with "Internal error: invalid_params" past its server count limit, or past 65536 bytes
// of their serialized list (gateway/session_local_mcp.py, validate_servers).
// Atomic mounts up to four servers of its own and then every server the
// person configured, so a person with a dozen servers lost every turn on that
// engine. Under a limit Atomic's own servers are always sent, then the
// person's in their configured order for as long as they fit.
import { ATOMIC_MCP_SERVERS } from "../turn-mcp.ts";

export interface AcpMcpServerLimit {
  /** The most servers one session may name. */
  count: number;
  /** The most bytes of the serialized list, when the agent caps that too. */
  bytes?: number;
}

/** The size an agent measures: compact JSON with every non-ASCII code unit
 * escaped, which is what Python's json.dumps writes. */
export function mcpListBytes(servers: readonly unknown[]): number {
  return JSON.stringify(servers).replace(/[\u0080-\uffff]/g, "\\u0000").length;
}

/** `kept` is what the session gets, in the order given; `left` names the
 * person's servers that did not fit. */
export function limitMcpServers<T extends { name: string }>(servers: readonly T[], limit: AcpMcpServerLimit | undefined): { kept: T[]; left: string[] } {
  if (!limit) return { kept: [...servers], left: [] };
  const kept = new Set(servers.filter((server) => ATOMIC_MCP_SERVERS.has(server.name)));
  const left: string[] = [];
  for (const server of servers) {
    if (kept.has(server)) continue;
    const fits = kept.size < limit.count && (limit.bytes === undefined || mcpListBytes([...kept, server]) <= limit.bytes);
    if (fits) kept.add(server);
    else left.push(server.name);
  }
  return { kept: servers.filter((server) => kept.has(server)), left };
}

const reported = new Set<string>();

/** The servers the last session on each engine had to leave out, for the one
 * line Settings shows under them. Replaced on every session an engine
 * establishes, so turning servers off clears it at the next turn. */
const leftOutByEngine = new Map<string, { names: ReadonlySet<string>; displayName: string; count: number; at: number }>();
/** A note about an engine nobody has used for this long is not news. */
const LEFT_OUT_NOTE_MAX_AGE_MS = 12 * 60 * 60_000;

/** Why bots on some engine do not get this server, or undefined. The engine
 * would refuse the whole session over its cap, so Atomic leaves the extra
 * servers out; without this line they look like servers that failed. */
export function engineLimitNotice(name: string, now = Date.now()): string | undefined {
  for (const entry of leftOutByEngine.values()) {
    if (!entry.names.has(name) || now - entry.at > LEFT_OUT_NOTE_MAX_AGE_MS) continue;
    return "Bots on " + entry.displayName + " leave this server out: " + entry.displayName + " takes at most " + entry.count + " MCP servers per session and you have more than that turned on. Turn off servers you do not use in Settings > Marketplace, or choose another engine for the bot.";
  }
  return undefined;
}

/** Forget what was recorded (tests). */
export function resetEngineLimitNotices(): void {
  leftOutByEngine.clear();
  reported.clear();
}

/** The servers a session is established with. The harness mints fresh tokens
 * every turn, so a session is established on most turns: the servers left out
 * are logged once per engine and set of names, not once per turn. */
export function sessionMcpServers<T extends { name: string }>(
  support: { driverKind: string; displayName: string; mcpServerLimit?: AcpMcpServerLimit },
  servers: readonly T[],
  log: (line: string) => void = console.error,
): T[] {
  const { kept, left } = limitMcpServers(servers, support.mcpServerLimit);
  if (left.length) leftOutByEngine.set(support.driverKind, { names: new Set(left), displayName: support.displayName, count: support.mcpServerLimit!.count, at: Date.now() });
  else leftOutByEngine.delete(support.driverKind);
  const key = `${support.driverKind}\n${left.join("\n")}`;
  if (left.length && !reported.has(key)) {
    reported.add(key);
    const cap = support.mcpServerLimit!;
    log(`[${support.driverKind}] ${support.displayName} takes at most ${cap.count} MCP servers per session` +
      `${cap.bytes === undefined ? "" : ` (${cap.bytes} bytes)`}: left out ${left.join(", ")}`);
  }
  return kept;
}
