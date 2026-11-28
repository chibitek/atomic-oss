/** Reviewed local reads exposed by the built-in agents MCP integration.
 * This exact catalog supplies MCP tool metadata only; names, prefixes, or
 * third-party annotations alone must never grant read access.
 * Session recall keeps its own-bot scope and may record a deduplicated access
 * disclosure in a room; it does not edit recalled messages or launch work.
 */
export const READ_ONLY_AGENT_TOOL_NAMES: ReadonlySet<string> = new Set([
  "list_bots",
  "list_team_setup",
  "list_shared_computers",
  "list_rooms",
  "list_threads",
  "check_delegation",
  "wait_delegation",
  "session_search",
  "session_read",
  "tool_result_read",
  "list_routines",
  "skills_list",
]);

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const);

export function isReadOnlyAgentTool(name: string): boolean {
  return READ_ONLY_AGENT_TOOL_NAMES.has(name);
}

export function agentToolAnnotations(name: string): typeof READ_ONLY_ANNOTATIONS | undefined {
  return isReadOnlyAgentTool(name) ? READ_ONLY_ANNOTATIONS : undefined;
}

/** What a Private Bot turn is never shown (agents-catalog.ts, profile
 * `privateBot`): it creates no bots, teams or rooms and asks Chibi instead.
 * The server refuses the endpoints behind them to it regardless
 * (server/personal-bot.ts PRIVATE_BOT_DENIED_INTERNAL_PATHS). */
export const PRIVATE_BOT_HIDDEN_TOOLS: ReadonlySet<string> = new Set([
  "create_bot", "start_bot_interview", "list_team_setup", "propose_team_setup", "propose_bot_deletion",
  "create_room", "manage_room", "post_to_room",
]);
