// One Nexus memory row as bot settings shows it (bot settings > Memory).
import type { NexusScope } from "./policy.ts";

/** A Nexus memory as bot settings shows it. */
export interface BotMemoryItem {
  id: string;
  title: string;
  content: string;
  createdAt: string | null;
  updatedAt: string | null;
  bot: string | null;
  surface: string | null;
  scope: NexusScope;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** One Nexus memory row (memory_list, memory_get, memory_search hit) as an
 * item, or null when it is not one. */
export function botMemoryItem(raw: unknown): BotMemoryItem | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const id = text(row.id);
  if (!id) return null;
  const source = (row.source && typeof row.source === "object" ? row.source : {}) as Record<string, unknown>;
  return {
    id,
    title: text(row.title),
    content: text(row.content),
    createdAt: text(row.created_at) || null,
    updatedAt: text(row.updated_at) || null,
    bot: text(source.bot) || null,
    surface: text(source.surface) || null,
    scope: source.scope === "personal" ? "personal" : "work",
  };
}
