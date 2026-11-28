// API keys that belong to one added provider account (shared/provider-accounts.ts),
// never to config.json. The packaged desktop app keeps them in credentials.bin
// and hands them to this process as one JSON env var at spawn; a save from it
// arrives with secretStorage=external and stays in memory here. Every other
// server keeps them in a separate 0600 file beside config.json, which
// workspace backups leave out.
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";

export const INSTANCE_KEYS_ENV = "OMB_INSTANCE_KEYS";
export const INSTANCE_KEYS_FILE = "instance-keys.json";
export const MAX_INSTANCE_KEY_LENGTH = 4096;

/** What the engines run with: the file's keys, overridden by the desktop's. */
const live = new Map<string, string>();
/** Exactly what the fallback file holds, so an externally stored key is
 * never copied into it. */
const fileBacked = new Map<string, string>();
let dataDir: string | null = null;

function decode(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return out; }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return out;
  for (const [id, key] of Object.entries(parsed)) {
    if (typeof key === "string" && key.trim() && key.length <= MAX_INSTANCE_KEY_LENGTH) out.set(id, key.trim());
  }
  return out;
}

export function loadInstanceKeys(directory: string, env: NodeJS.ProcessEnv = process.env): void {
  dataDir = directory;
  live.clear();
  fileBacked.clear();
  try {
    for (const [id, key] of decode(readFileSync(join(directory, INSTANCE_KEYS_FILE), "utf8"))) fileBacked.set(id, key);
  } catch { /* no saved keys */ }
  for (const [id, key] of fileBacked) live.set(id, key);
  const external = env[INSTANCE_KEYS_ENV];
  if (external !== undefined) {
    for (const [id, key] of decode(external)) live.set(id, key);
    // Read once; nothing spawned later should inherit every account's key.
    delete env[INSTANCE_KEYS_ENV];
  }
}

export function instanceKeys(): ReadonlyMap<string, string> {
  return live;
}

function writeFile(): void {
  if (!dataDir) throw new Error("Account keys are not ready yet.");
  const path = join(dataDir, INSTANCE_KEYS_FILE);
  if (!fileBacked.size) {
    rmSync(path, { force: true });
    return;
  }
  mkdirSync(dataDir, { recursive: true });
  writeFileAtomic(path, JSON.stringify(Object.fromEntries(fileBacked), null, 2), { mode: 0o600 });
}

/** Save (or, with "", forget) one account's key. `external` means the
 * desktop app already committed it to its encrypted store. */
export function saveInstanceKey(instanceId: string, key: string, options: { external: boolean }): void {
  const secret = key.trim();
  const hadFileCopy = fileBacked.has(instanceId);
  if (secret && !options.external) fileBacked.set(instanceId, secret);
  else fileBacked.delete(instanceId);
  if ((secret && !options.external) || hadFileCopy) writeFile();
  if (secret) live.set(instanceId, secret);
  else live.delete(instanceId);
}

export function removeInstanceKey(instanceId: string): void {
  saveInstanceKey(instanceId, "", { external: false });
}
