/** The key the removed connected-apps integration left in stored data.
 *
 * Atomic removed that integration on 2026-10-09; apps now connect through the
 * vendor's own MCP server (Settings > Marketplace > MCP servers). Config files,
 * bots and team backups written by older versions can still carry this key
 * (a top-level config section holding its project key, a per-bot switch, and
 * the same switch in saved new-bot defaults). Readers drop it so old data
 * loads cleanly, and nothing writes it again. Kept as data, never called. */
export const REMOVED_INTEGRATION_KEY = "composio";

type JsonRecord = Record<string, unknown>;

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A copy of a stored record without the removed key, or the same record when
 * it never had one. */
export function withoutRemovedKey<T>(record: T): T {
  if (!isRecord(record) || !Object.hasOwn(record, REMOVED_INTEGRATION_KEY)) return record;
  const { [REMOVED_INTEGRATION_KEY]: _removed, ...rest } = record;
  return rest as T;
}

/** A stored config document without the removed section and without the
 * removed switch in its saved new-bot defaults. `changed` says whether
 * anything was dropped, so a one-time migration writes only when it must. */
export function configWithoutRemovedIntegration<T>(document: T): { document: T; changed: boolean } {
  if (!isRecord(document)) return { document, changed: false };
  let changed = false;
  let next: JsonRecord = document;
  if (Object.hasOwn(next, REMOVED_INTEGRATION_KEY)) {
    next = withoutRemovedKey(next);
    changed = true;
  }
  const defaults = next.newBotDefaults;
  if (isRecord(defaults) && isRecord(defaults.profile) && Object.hasOwn(defaults.profile, REMOVED_INTEGRATION_KEY)) {
    next = { ...next, newBotDefaults: { ...defaults, profile: withoutRemovedKey(defaults.profile) } };
    changed = true;
  }
  return { document: next as T, changed };
}
