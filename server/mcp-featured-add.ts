// Adding a Marketplace server: only the official, vendor-run endpoints in
// shared/mcp-featured.ts, each run through Atomic's pinned OAuth bridge. The
// open MCP Registry is not offered: anyone can publish there, and Atomic
// cannot tell where a community server sends the person's data. A power user
// can still add any server by hand under Settings > Marketplace > MCP servers.
import { MCP_REMOTE_PACKAGE, featuredMcpServer, type McpFeaturedServer } from "../shared/mcp-featured.ts";
import { slugMcpName } from "./mcp-registry.ts";

/** The OAuth bridge Atomic already runs remote servers through (see
 * electron/chibitek-defaults.mjs MCP_REMOTE_PACKAGE; a test keeps them equal).
 * Pinned so its saved sign-ins survive a new mcp-remote release. */
export { MCP_REMOTE_PACKAGE };

export interface AddPlan {
  name: string;
  entry: Record<string, unknown>;
}

/** A free config name from the server's own name: "notion", then "notion-2". */
export function freeMcpName(preferred: string, taken: (name: string) => boolean): string {
  const base = slugMcpName(preferred) || "mcp-server";
  if (!taken(base)) return base;
  for (let n = 2; n < 100; n += 1) {
    const candidate = `${base.slice(0, 32 - String(n).length - 1)}-${n}`;
    if (!taken(candidate)) return candidate;
  }
  return `${base.slice(0, 23)}-${Date.now().toString(36).slice(-8)}`;
}

/** The config entry a featured service becomes: its official URL through the
 * OAuth bridge. */
export function planFeaturedAdd(featured: McpFeaturedServer, taken: (name: string) => boolean): AddPlan {
  return { name: freeMcpName(featured.id, taken), entry: { command: "npx", args: ["-y", MCP_REMOTE_PACKAGE, featured.url], env: {} } };
}

export { featuredMcpServer };
