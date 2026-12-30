// PAW sync v1.
//
// Pull: the organization layer and the person's department packs (plus
// paw.yaml) come from a source and replace what is on disk, read-only for
// staff. Two sources:
//   nexus  Nexus (server/paw/nexus-sync.ts). The default: a paw.yaml that
//          does not say `sync.source: local` syncs with Nexus. When Nexus
//          cannot be reached, is not signed in, or holds no workspace yet,
//          the last copy on disk keeps working.
//   local  a folder on this computer or a shared drive (paw.yaml
//          sync.localSource, or Settings), only when paw.yaml says
//          `sync.source: local`.
//
// A paw.yaml still on the old broken default (local, from the
// ~/workspace/PAW-seed/chibitek folder that was never copied there) is
// switched to Nexus by migrateBrokenLocalDefault.
//
// The person's own files (me/, never me/personal/, plus their bot folders
// such as developer/, handoffs/ and chief-of-staff/) sync both ways with
// Nexus under their identity when the source is Nexus.
//
// No secrets: a file that looks like it holds a credential is never pulled
// or pushed (shared/redact.ts, the same patterns that scrub transcripts).
import { existsSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { looksLikeSecret, type ChangeRequestStore } from "./change-requests.ts";
import { PAW_MANIFEST_FILE, parseManifest, type PawManifest } from "./manifest.ts";
import { PAW_NEXUS_SYNC_SUPPORTED, pullSharedLayers, type PawNexusClient } from "../editions/current.ts";
import { isPersonalSyncPath } from "./personal-paths.ts";

import { applyLocks, isWritable, listFiles, readText, writeText } from "./workspace.ts";

export { isPersonalSyncPath };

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

/** Which source this computer uses. Nexus unless paw.yaml says local. */
export function chooseSource(manifest: PawManifest, options: { localSource?: string; home?: string; nexus?: () => PawNexusClient | null; env?: NodeJS.ProcessEnv }): PawSyncSource | null {
  if (manifest.sync.source === "nexus") {
    return new NexusSource(options.nexus ?? (() => null));
  }
  const folder = options.localSource?.trim() || manifest.sync.localSource;
  return folder ? new LocalFolderSource(expandHome(folder, options.home)) : null;
}

/** The folder the old default paw.yaml named, which was never created. */
export const BROKEN_DEFAULT_LOCAL_SOURCE = "~/workspace/PAW-seed/chibitek";

function samePath(a: string, b: string): boolean {
  const clean = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  return clean(a) === clean(b);
}

function folderHasManifest(folder: string): boolean {
  return existsSync(join(folder, PAW_MANIFEST_FILE));
}

/** True when this paw.yaml is still on the old broken local default: it
 * says local and names the PAW-seed folder, that folder does not hold a
 * paw.yaml, and Settings does not point at a local folder of its own that
 * exists. A custom local folder is always kept as it is. */
export function isBrokenLocalDefault(manifest: PawManifest, options: { localSource?: string; home?: string } = {}): boolean {
  if (manifest.sync.source !== "local") return false;
  const home = options.home ?? homedir();
  const named = manifest.sync.localSource.trim();
  const seed = expandHome(BROKEN_DEFAULT_LOCAL_SOURCE, home);
  if (!named || !(samePath(named, BROKEN_DEFAULT_LOCAL_SOURCE) || samePath(expandHome(named, home), seed))) return false;
  if (folderHasManifest(seed)) return false;
  const settings = options.localSource?.trim();
  if (settings && !samePath(settings, BROKEN_DEFAULT_LOCAL_SOURCE) && folderHasManifest(expandHome(settings, home))) return false;
  return true;
}

/** Switch a paw.yaml on the old broken local default to Nexus, keeping the
 * rest of the file as written. Returns true when the file was changed. */
export function migrateBrokenLocalDefault(root: string, options: { localSource?: string; home?: string } = {}): boolean {
  if (!PAW_NEXUS_SYNC_SUPPORTED) return false;
  const raw = readText(root, PAW_MANIFEST_FILE);
  if (raw === null || !isBrokenLocalDefault(parseManifest(raw), options)) return false;
  const lines = raw.split("\n");
  let inSync = false;
  let changed = false;
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    if (/^\S/.test(line)) inSync = /^sync:\s*(#.*)?$/.test(line);
    if (!inSync) continue;
    const match = /^(\s+source:\s*)(["']?)local\2(\s*(?:#.*)?)$/.exec(line);
    if (match) {
      lines[index] = match[1]! + match[2]! + "nexus" + match[2]! + match[3]!;
      changed = true;
      break;
    }
  }
  if (!changed) return false;
  writeText(root, PAW_MANIFEST_FILE, lines.join("\n"), { locked: !isWritable(root, PAW_MANIFEST_FILE) });
  return true;
}
