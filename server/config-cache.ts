import { statSync } from "node:fs";
import { join } from "node:path";

import { DATA_DIR, loadConfig, type AppConfig } from "./config.ts";

/** `derive(loadConfig())`, worked out again only when config.json changes:
 * a new file (every save renames one into place), a new size, a new
 * modification time, or new permissions or owner. For values read on every
 * request or stream frame, where parsing the file each time costs more than
 * the work itself. A file that is missing, saved in the last two seconds, or
 * that loadConfig() could not use (unreadable, a failed read, invalid JSON)
 * is read on every call: a second write inside one clock tick is never
 * missed, and a file that is fixed is used again on the next call. */
export function cacheUntilConfigChanges<T>(derive: (config: AppConfig) => T): () => T {
  let cached: { stamp: string; value: T } | null = null;
  return () => {
    let stamp: string | null = null;
    try {
      const file = statSync(join(DATA_DIR, "config.json"), { bigint: true });
      if (Date.now() - Number(file.mtimeMs) >= 2_000) stamp = `${file.ino}:${file.size}:${file.mtimeNs}:${file.ctimeNs}`;
    } catch {
      // Missing or out of reach: read it the way loadConfig() always has.
    }
    if (stamp !== null && cached?.stamp === stamp) return cached.value;
    const value = derive(loadConfig());
    cached = stamp === null ? null : { stamp, value };
    return value;
  };
}
