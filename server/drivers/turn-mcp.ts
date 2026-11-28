// The MCP servers a turn mounts on an engine that takes them per session
// (the ACP family, Muse Code): Atomic's own tools first, then the person's
// own servers. Each engine maps this list to its wire shape.
import type { SendTurnInput } from "../contracts.ts";
import { gateServer, resultBudget } from "../mcp-gate-config.ts";

export type TurnMcpServer =
  | { name: string; command: string; args: string[]; env: Record<string, string> }
  | { type: "http" | "sse"; name: string; url: string; headers: Record<string, string> };

/** The names Atomic's own servers mount under (below); a person's server
 * never takes one of them. */
export const ATOMIC_MCP_SERVERS: ReadonlySet<string> = new Set(["agents", "atomic_accounts", "browser", "computer"]);

export function turnMcpServers(turn: SendTurnInput): TurnMcpServer[] {
  const servers: TurnMcpServer[] = [];
  const agents = turn.integrations?.agents;
  if (agents) servers.push({ name: "agents", command: agents.command, args: agents.args, env: agents.env });
  const accounts = turn.integrations?.accounts;
  if (accounts) servers.push({ name: "atomic_accounts", command: accounts.command, args: accounts.args, env: accounts.env });
  const browser = turn.integrations?.browser;
  if (browser) servers.push({ name: "browser", command: browser.command, args: browser.args, env: browser.env });
  // The bot's computer, mounted exactly like the Claude driver does:
  // host and sandbox Cua connections expose Cua Driver's own MCP server.
  // (A cloud box is not mounted here at all: a cloud turn runs ON the box.)
  const local = turn.integrations?.localComputer;
  if (local) servers.push({ name: "computer", command: local.command, args: local.args, env: local.env ?? {} });
  // user-configured servers, after the built-ins: a residual name
  // collision keeps the built-in (reserved names are filtered at the
  // config boundary; this is defense in depth).
  // A stdio server is mounted through the MCP gate, as the Claude
  // driver does: it trims oversized results and, above all, hands the
  // agent provider-safe tool schemas. One schema Gemini refuses (a
  // nullable type, a numeric const) otherwise fails every turn of the
  // session with a bare "Bad Request".
  const budget = resultBudget();
  for (const [name, server] of Object.entries(turn.integrations?.custom ?? {})) {
    if (servers.some((existing) => existing.name === name)) continue;
    if ("url" in server) {
      servers.push({ type: server.type, name, url: server.url, headers: server.headers });
      continue;
    }
    const gated = gateServer({ name, server, threadId: turn.threadId, budget, nodeEnv: { ELECTRON_RUN_AS_NODE: "1" } });
    servers.push(gated
      ? { name, command: gated.command, args: gated.args, env: gated.env }
      : { name, command: server.command, args: server.args, env: server.env });
  }
  return servers;
}

/** Only the stdio servers, for an engine with no remote transport. */
export function turnStdioMcpServers(turn: SendTurnInput): Array<Extract<TurnMcpServer, { command: string }>> {
  return turnMcpServers(turn).filter((server): server is Extract<TurnMcpServer, { command: string }> => "command" in server);
}
