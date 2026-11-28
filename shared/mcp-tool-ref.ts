// Which MCP server and tool an engine's tool label names. Shared by the
// server (approval decisions) and the app (tool rows in the transcript).

export const MCP_TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;

/** Which configured server and tool a permission label names, if any. The
 * shapes engines print for an MCP tool call:
 *   mcp__<server>__<tool>          Claude Code (and engines that copy it)
 *   <tool> (<server> MCP Server)    Gemini CLI, Qwen Code
 *   <server>__<tool>, <server>:<tool>, <server>.<tool>, <server>/<tool>,
 *   <server>_<tool>                 OpenCode, Hermes, pi and others
 * Longer server names are tried first, so `my_srv` wins over `my`. A match
 * only ever NAMES a tool; whether it may skip the card is decided from that
 * server's own hints, so a coincidental match cannot approve anything. */
export function mcpToolRefFromLabel(label: string, servers: readonly string[]): { server: string; tool: string } | null {
  const text = label.trim();
  if (!text) return null;
  const ordered = [...servers].sort((a, b) => b.length - a.length);
  const accept = (server: string, tool: string) => (MCP_TOOL_NAME.test(tool) ? { server, tool } : null);
  for (const server of ordered) {
    const claude = `mcp__${server}__`;
    if (text.startsWith(claude)) {
      const hit = accept(server, text.slice(claude.length));
      if (hit) return hit;
    }
    const display = new RegExp(`^(\\S+) \\(${server.replace(/[.*+?^${}()|[\]\\-]/g, "\\$&")} MCP Server\\)$`).exec(text);
    if (display) {
      const hit = accept(server, display[1]!);
      if (hit) return hit;
    }
  }
  for (const separator of ["__", ":", ".", "/", "_"]) {
    for (const server of ordered) {
      if (!text.startsWith(`${server}${separator}`)) continue;
      const hit = accept(server, text.slice(server.length + separator.length));
      if (hit) return hit;
    }
  }
  return null;
}

/** "get_my_tasks" -> "Get my tasks". */
export function humanizeToolName(tool: string): string {
  const words = tool.replace(/[_.-]+/g, " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : tool;
}

/** "mochii" -> "Mochii", "google-drive" -> "Google Drive". */
export function humanizeServerName(server: string): string {
  return server
    .split(/[_.-]+/)
    .filter(Boolean)
    .map(word => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ") || server;
}
