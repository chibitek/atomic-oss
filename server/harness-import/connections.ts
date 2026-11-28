// How Atomic reaches the apps a Grok Bot fleet used. Apps are connected in
// Nexus (Chibitek's platform: self-hosted Nango for the OAuth connection,
// Stiki for identity), never in Atomic: every bot reaches Nexus through the
// seeded `nexus` MCP server and the person's one Stiki sign-in, so a Nexus
// tool acts as that person. Connections are per person (or per organisation),
// not per bot, and no token is ever stored in Atomic.
//
// Update this table when Nexus ships a connector. Keys are the importer's app
// slugs (rules.ts `apps`); `connector` is the Nexus catalog key
// (Nexus src/connectors/catalog.ts).
import type { ConversionResult } from "./convert.ts";

/** ready: already reachable. coming-soon: in the Nexus catalog, not available
 * yet. not-in-nexus: Nexus has no connector for it. */
export type AppConnectionStatus = "ready" | "coming-soon" | "not-in-nexus";

export interface AppConnection {
  /** The Nexus connector catalog key, or null when Nexus has none. */
  connector: string | null;
  status: AppConnectionStatus;
}

export const APP_CONNECTIONS: Readonly<Record<string, AppConnection>> = Object.freeze({
  // Its own seeded MCP server (electron/chibitek-defaults.mjs), not a Nexus connector.
  mochii: { connector: null, status: "ready" },
  // Built and read-only, but behind NEXUS_CONNECTORS_ENABLED, which is off in production.
  github: { connector: "github", status: "coming-soon" },
  gmail: { connector: "google-workspace", status: "coming-soon" },
  googlecalendar: { connector: "google-workspace", status: "coming-soon" },
  googledrive: { connector: "google-workspace", status: "coming-soon" },
  outlook: { connector: "microsoft-365", status: "coming-soon" },
  slack: { connector: "slack", status: "coming-soon" },
  autotask: { connector: "autotask", status: "coming-soon" },
  supabase: { connector: null, status: "not-in-nexus" },
  linkedin: { connector: null, status: "not-in-nexus" },
  youtube: { connector: null, status: "not-in-nexus" },
  heygen: { connector: null, status: "not-in-nexus" },
});

export const connectionFor = (slug: string): AppConnection =>
  APP_CONNECTIONS[slug] ?? { connector: null, status: "not-in-nexus" };

/** The servers every imported bot must be able to reach: Mochii, and Nexus
 * for every connected app. */
export const IMPORTED_BOT_MCP_SERVERS = ["mochii", "nexus"] as const;

/**
 * A bot's explicit MCP server list after import. A bot without a list reaches
 * every enabled server, including ones added later; an explicit list keeps a
 * future server from reaching the imported bots. Starts from the bot's own
 * list, or the servers it reaches today, and adds Mochii and Nexus.
 */
export function importedBotMcpServers(current: readonly string[] | undefined, enabled: readonly string[]): string[] {
  return [...new Set([...(current ?? enabled), ...IMPORTED_BOT_MCP_SERVERS])];
}

export interface BotApp extends AppConnection {
  slug: string;
  label: string;
}

/** The apps each bot used in Grok Bot, by bot key: named in its own
 * instructions or jobs, or in a skill it owns. */
export function appsByBot(result: ConversionResult): Map<string, BotApp[]> {
  const report = result.report;
  const keyByName = new Map(report.bots.map((bot) => [bot.name, bot.key]));
  const ownersBySkill = new Map(report.skills.map((skill) => [skill.slug, skill.ownerKeys]));
  const out = new Map<string, BotApp[]>();
  for (const app of report.apps) {
    const keys = new Set<string>();
    for (const user of app.usedBy) {
      if (user.startsWith("skill ")) for (const key of ownersBySkill.get(user.slice(6)) ?? []) keys.add(key);
      else if (keyByName.has(user)) keys.add(keyByName.get(user)!);
    }
    for (const key of keys) out.set(key, [...(out.get(key) ?? []), { slug: app.slug, label: app.label, ...connectionFor(app.slug) }]);
  }
  return out;
}
