// What makes two turns' mcpServers "the same session inputs". A built-in
// proxy's turn token is minted fresh every turn, but the proxy reads the
// current one from `<VAR>_FILE` per request (server/turn-token.ts), so a new
// value of `<VAR>` alone needs no session/load. Any other change still does.
type SessionMcpServer = { env?: Array<{ name: string; value: string }> } & Record<string, unknown>;

export function mcpSessionKey(servers: readonly SessionMcpServer[]): string {
  return JSON.stringify(servers.map((server) => {
    if (!server.env) return server;
    const names = new Set(server.env.map((entry) => entry.name));
    return { ...server, env: server.env.filter((entry) => !names.has(`${entry.name}_FILE`)) };
  }));
}
