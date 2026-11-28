// PAW sync v1.
//
// Pull: the organization layer and the person's department packs (plus
// paw.yaml) come from a source and replace what is on disk, read-only for
// staff. Two sources:
//   local  a folder on this computer or a shared drive (paw.yaml
//          sync.localSource, or Settings). This is what v1 uses.
//   nexus  Nexus (server/paw/nexus-sync.ts). Behind the `paw.sync.source:
//          nexus` setting plus the ATOMIC_PAW_NEXUS=1 flag until the Nexus
//          side is live for everyone. When Nexus cannot be reached, or holds
//          no workspace yet, the last copy on disk keeps working.
//
// The person's own layer (me/, never me/personal/) syncs both ways with
// Nexus under their identity when the source is Nexus.
//
// No secrets: a file that looks like it holds a credential is never pulled
// or pushed (shared/redact.ts, the same patterns that scrub transcripts).
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { looksLikeSecret, type ChangeRequestStore } from "./change-requests.ts";
import { PAW_MANIFEST_FILE, parseManifest, type PawManifest } from "./manifest.ts";
import { pullSharedLayers, type PawNexusClient } from "./nexus-sync.ts";
import { applyLocks, listFiles, readText, writeText } from "./workspace.ts";

export interface PulledLayer {
  /** Relative path to text: paw.yaml, org/**, departments/<id>/**. */
  files: Record<string, string>;
}

export interface PawSyncSource {
  kind: "local" | "nexus";
  /** Null when the source is not reachable right now. */
  pull(departments: readonly string[]): Promise<PulledLayer | null>;
  describe(): string;
}

export function expandHome(path: string, home: string = homedir()): string {
  if (path === "~") return home;
  if (path.startsWith("~/") || path.startsWith("~\\")) return resolve(home, path.slice(2));
  return resolve(home, path);
}

export class LocalFolderSource implements PawSyncSource {
  readonly kind = "local" as const;
  private readonly folder: string;

  constructor(folder: string) {
    this.folder = folder;
  }

  describe(): string {
    return this.folder;
  }

  async pull(departments: readonly string[]): Promise<PulledLayer | null> {
    if (!existsSync(join(this.folder, PAW_MANIFEST_FILE))) return null;
    const files: Record<string, string> = {};
    const wanted = (path: string) => path === PAW_MANIFEST_FILE || path.startsWith("org/") ||
      departments.some((department) => path.startsWith(`departments/${department}/`));
    for (const path of listFiles(this.folder)) {
      if (!wanted(path)) continue;
      try {
        files[path] = readFileSync(join(this.folder, ...path.split("/")), "utf8");
      } catch {
        // unreadable: skipped this time
      }
    }
    return { files };
  }
}

export const PAW_NEXUS_FLAG = "ATOMIC_PAW_NEXUS";

export function nexusSyncEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[PAW_NEXUS_FLAG] === "1";
}

export class NexusSource implements PawSyncSource {
  readonly kind = "nexus" as const;
  private readonly client: () => PawNexusClient | null;

  constructor(client: () => PawNexusClient | null) {
    this.client = client;
  }

  describe(): string {
    return "Nexus";
  }

  /** Null when Nexus is not connected, cannot be reached, or holds no workspace yet. */
  async pull(departments: readonly string[]): Promise<PulledLayer | null> {
    const client = this.client();
    if (!client) return null;
    try {
      return await pullSharedLayers(client, departments);
    } catch {
      return null;
    }
  }
}

export interface SyncResult {
  ok: boolean;
  source: string;
  written: number;
  removed: number;
  skippedSecrets: string[];
  message: string;
}

/** Pull and apply. Files under org/ and the joined departments that the
 * source no longer has are removed; the person's layer is never touched. */
export async function pullLayers(input: {
  root: string;
  source: PawSyncSource;
  departments: readonly string[];
  personEmail: string;
  store?: ChangeRequestStore;
}): Promise<SyncResult> {
  const pulled = await input.source.pull(input.departments);
  if (!pulled) {
    return { ok: false, source: input.source.describe(), written: 0, removed: 0, skippedSecrets: [], message: `${input.source.kind === "nexus" ? "Nexus" : "The sync folder"} is not available. The last copy keeps working.` };
  }
  const skippedSecrets: string[] = [];
  let written = 0;
  for (const [path, body] of Object.entries(pulled.files)) {
    if (looksLikeSecret(body)) {
      skippedSecrets.push(path);
      continue;
    }
    if (readText(input.root, path) !== body) {
      writeText(input.root, path, body);
      written++;
    }
    input.store?.setBaseline(path, body);
  }
  let removed = 0;
  const kept = new Set(Object.keys(pulled.files));
  const synced = [...listFiles(input.root, "org"), ...input.departments.flatMap((department) => listFiles(input.root, `departments/${department}`))];
  for (const path of synced) {
    if (kept.has(path)) continue;
    rmSync(join(input.root, ...path.split("/")), { force: true });
    input.store?.dropBaseline(path);
    removed++;
  }
  const manifest = parseManifest(readText(input.root, PAW_MANIFEST_FILE) ?? "");
  applyLocks(input.root, manifest, input.personEmail);
  return {
    ok: true, source: input.source.describe(), written, removed, skippedSecrets,
    message: skippedSecrets.length ? `Synced. ${skippedSecrets.length} file(s) looked like they held a password or key and were left out.` : "Synced.",
  };
}

/** Which source this computer uses. */
export function chooseSource(manifest: PawManifest, options: { localSource?: string; home?: string; nexus?: () => PawNexusClient | null; env?: NodeJS.ProcessEnv }): PawSyncSource | null {
  if (manifest.sync.source === "nexus" && nexusSyncEnabled(options.env)) {
    return new NexusSource(options.nexus ?? (() => null));
  }
  const folder = options.localSource?.trim() || manifest.sync.localSource;
  return folder ? new LocalFolderSource(expandHome(folder, options.home)) : null;
}

/** The person's layer to back up: me/ without me/personal/ and without
 * anything that looks like a secret. */
export function personalBackupFiles(root: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const path of listFiles(root, "me")) {
    if (path.startsWith("me/personal/")) continue;
    const body = readText(root, path);
    if (body !== null && !looksLikeSecret(body)) files[path] = body;
  }
  return files;
}
