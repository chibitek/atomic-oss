import { randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const NEXUS_RELAY_DIR = "nexus-relay";
export const INSTALL_ID_FILENAME = "install-id";

export function relayDataDir(dataDir: string): string {
  return join(dataDir, NEXUS_RELAY_DIR);
}

export function installIdPath(dataDir: string): string {
  return join(relayDataDir(dataDir), INSTALL_ID_FILENAME);
}

export function isValidInstallId(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value.trim());
}

/** Stable per-install Atomic ID stored outside bots.json under <dataDir>/nexus-relay/install-id.
 * Excluded from workspace backups so restoring a backup onto another Mac never duplicates it. */
export function loadOrCreateInstallId(dataDir: string): string {
  const path = installIdPath(dataDir);
  try {
    const existing = readFileSync(path, "utf8").trim();
    if (isValidInstallId(existing)) return existing.toLowerCase();
  } catch {
    // Missing or unreadable — create a fresh per-install ID below.
  }

  const created = randomUUID().toLowerCase();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, `${created}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {
    // Windows / restricted FS — best-effort mode.
  }
  renameSync(tmp, path);
  return created;
}
