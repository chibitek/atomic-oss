// The app-wide MCP server list (Plugins → MCP servers), shared by every
// place that shows it per bot, such as the Access section's switches.
// One fetch, cached for the window; `refresh` after
// the Plugins panel changes the list.
import { useEffect, useSyncExternalStore } from "react";

import { api } from "@/state/store";

export interface McpServerSummary {
  name: string;
  enabled: boolean;
}

let cached: { servers: McpServerSummary[] | null; error: boolean } = { servers: null, error: false };
let inflight: Promise<McpServerSummary[]> | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const snapshot = () => cached;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

/** Publish an authoritative read or mutation result without another request. */
export function updateMcpServers(servers: McpServerSummary[]): void {
  generation += 1;
  inflight = null;
  cached = { servers: servers.map(({ name, enabled }) => ({ name, enabled: Boolean(enabled) })), error: false };
  for (const listener of listeners) listener();
}

export function loadMcpServers(force = false): Promise<McpServerSummary[]> {
  if (!force && cached.servers && !cached.error) return Promise.resolve(cached.servers);
  if (!force && inflight) return inflight;
  const requestGeneration = ++generation;
  inflight = api("/api/mcp/servers")
    .then((result) => {
      if (requestGeneration === generation) updateMcpServers(result.servers ?? []);
      return cached.servers ?? [];
    })
    .catch(() => {
      if (requestGeneration === generation) {
        cached = { ...cached, error: true };
        for (const listener of listeners) listener();
      }
      return cached.servers ?? [];
    })
    .finally(() => {
      if (requestGeneration === generation) inflight = null;
    });
  return inflight;
}

/** The list, or null until the first load settles. Re-renders when any
 * caller refreshes it. */
export function useMcpServers(): { servers: McpServerSummary[] | null; error: boolean; refresh: () => Promise<McpServerSummary[]> } {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    // Keep the instant cached view, but pick up edits from another window
    // or the config CLI whenever Access is opened again.
    void loadMcpServers(true);
  }, []);
  return { ...current, refresh: () => loadMcpServers(true) };
}

/** The servers a bot actually mounts: its own list when it has one (names
 * that no longer exist fall away), else every enabled server. Mirrors
 * server/config.ts customMcpServers so the controls and the turn agree. */
export function mcpServersForBot(all: McpServerSummary[], own: string[] | null | undefined): McpServerSummary[] {
  const enabled = all.filter((server) => server.enabled);
  if (own == null) return enabled;
  return enabled.filter((server) => own.includes(server.name));
}

interface ServerListBot {
  name: string;
  mcpServers?: string[] | null;
  personal?: boolean;
  hidden?: boolean;
  chiefOfStaff?: boolean;
}

/** The bots a server that was just turned on does not reach: those with a list
 * of their own that leaves it out, on its side of the Personal line. Chibi first. */
export function botsMissingServer<T extends ServerListBot>(bots: readonly T[], name: string, personal: boolean): T[] {
  return bots
    .filter((bot) => !bot.hidden && (bot.personal === true) === personal && bot.mcpServers != null && !bot.mcpServers.includes(name))
    .sort((a, b) => Number(b.chiefOfStaff === true) - Number(a.chiefOfStaff === true) || a.name.localeCompare(b.name));
}

export type AddedServiceState = "loading" | "gone" | "off" | "not-allowed" | "ready";

/** How a server a bot's card names stands for that bot right now. */
export function addedServiceState(servers: McpServerSummary[] | null, name: string, bot: ServerListBot | undefined, personal: readonly string[]): AddedServiceState {
  if (!servers) return "loading";
  const server = servers.find((entry) => entry.name === name);
  if (!server || !bot || personal.includes(name) !== (bot.personal === true)) return "gone";
  if (!server.enabled) return "off";
  return mcpServersForBot([server], bot.mcpServers).length ? "ready" : "not-allowed";
}

/** Just the configured server names, for labelling tool calls in a
 * transcript. Uses the cache and loads once, never per row. */
export function useMcpServerNames(): readonly string[] {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    void loadMcpServers();
  }, []);
  return current.servers?.map((server) => server.name) ?? [];
}
