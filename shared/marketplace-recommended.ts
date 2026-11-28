// "Recommended for your business": the apps most small companies ask a bot
// to connect first, each with the best way Atomic has to connect it today:
//   direct  an official server Atomic signs in to itself (shared/mcp-featured.ts)
//   claude  the vendor's official connector in the person's Claude account
//           (shared/claude-connectors.ts), used by bots on the Claude engine
//   none    not available yet; the person can suggest it to Chibitek
// A direct server always wins, so moving a vendor into the featured list
// upgrades its path here without another change.
import { claudeAccountConnector, type ClaudeAccountConnector } from "./claude-connectors.ts";
import { featuredMcpServer, type McpFeaturedServer } from "./mcp-featured.ts";

export interface RecommendedService {
  /** Stable key, also the search the Marketplace runs for it. */
  name: string;
  featured?: string;
  claude?: string;
}

export const RECOMMENDED_SERVICES: readonly RecommendedService[] = Object.freeze([
  { name: "QuickBooks", claude: "quickbooks" },
  { name: "Granola", featured: "granola" },
  { name: "Gmail", claude: "gmail" },
  { name: "Google Calendar", claude: "google-calendar" },
  { name: "Google Drive", claude: "google-drive" },
  { name: "Microsoft 365", claude: "microsoft-365" },
  { name: "Slack", claude: "slack" },
  { name: "Zoom", claude: "zoom" },
  { name: "Docusign", claude: "docusign" },
  { name: "HubSpot", featured: "hubspot" },
  { name: "Stripe", featured: "stripe" },
  { name: "Canva", featured: "canva" },
  { name: "Notion", featured: "notion" },
  { name: "Asana", featured: "asana" },
]);

export type RecommendedPath =
  | { kind: "direct"; server: McpFeaturedServer }
  | { kind: "claude"; connector: ClaudeAccountConnector }
  | { kind: "none" };

export function recommendedPath(service: RecommendedService): RecommendedPath {
  const server = service.featured ? featuredMcpServer(service.featured) : undefined;
  if (server) return { kind: "direct", server };
  const connector = service.claude ? claudeAccountConnector(service.claude) : undefined;
  if (connector) return { kind: "claude", connector };
  return { kind: "none" };
}
