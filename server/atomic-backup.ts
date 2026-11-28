// ~/atomic_backup: backups kept on this computer, outside the app's data
// folder so they survive a reinstall. Two kinds live there:
//
// - workspace/: a copy of every "Export full backup" (encrypted .ombbackup),
//   which Settings > Backups can import again without picking the file;
// - local-vm/<vm>/: each Local VM's browser profiles (Firefox, Chrome,
//   Chromium: logins, cookies, history), copied every hour they changed.
//   `latest` is replaced each time and `previous` keeps the copy before it.
//
// history.json records every backup taken, newest last.
import { execFile } from "node:child_process";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";

export const ATOMIC_BACKUP_DIR = join(homedir(), "atomic_backup");
export const BROWSER_BACKUP_INTERVAL_MS = 60 * 60_000;
const HISTORY_FILE = "history.json";
const HISTORY_LIMIT = 500;
/** Lock files a running browser leaves, and caches it rebuilds itself. */
const SKIPPED_NAMES = new Set(["SingletonLock", "SingletonSocket", "SingletonCookie", ".parentlock", "lock", "cache2", "Cache", "Code Cache", "GPUCache"]);

export type BackupHistoryEntry =
  | {
    at: string;
    kind: "local-vm-browser";
    /** "shared", or the per-bot workspace folder name. */
    vm: string;
    path: string;
    bytes: number;
    /** Newest file change in the profiles when copied; an unchanged profile is not copied again. */
    sourceChangedAt: number;
  }
  | { at: string; kind: "workspace"; path: string; bytes: number };

export type BrowserBackupEntry = Extract<BackupHistoryEntry, { kind: "local-vm-browser" }>;

/** One backup Settings lists: a file or folder that is on disk now. */
export interface SavedBackup {
  kind: BackupHistoryEntry["kind"];
  at: string;
  path: string;
  bytes: number;
  vm?: string;
  /** Local VM copies: which of the two slots this is. */
  slot?: "latest" | "previous";
}

export interface BackupOptions {
  root?: string;
  now?: () => Date;
}

const profilesDir = (workspaceDir: string) => join(workspaceDir, ".browser-profiles");

async function newestChange(dir: string): Promise<{ newest: number; bytes: number; files: number }> {
  let newest = 0;
  let bytes = 0;
  let files = 0;
  const walk = async (path: string) => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      if (SKIPPED_NAMES.has(entry.name)) continue;
      const child = join(path, entry.name);
      if (entry.isDirectory()) await walk(child);
      else if (entry.isFile()) {
        const info = await stat(child);
        newest = Math.max(newest, info.mtimeMs);
        bytes += info.size;
        files++;
      }
    }
  };
  await walk(dir);
  return { newest, bytes, files };
}

export async function readBackupHistory(root = ATOMIC_BACKUP_DIR): Promise<BackupHistoryEntry[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(root, HISTORY_FILE), "utf8"));
    return Array.isArray(parsed) ? (parsed as BackupHistoryEntry[]) : [];
  } catch {
    return [];
  }
}

async function appendHistory(root: string, history: BackupHistoryEntry[], entry: BackupHistoryEntry): Promise<void> {
  const next = [...history, entry].slice(-HISTORY_LIMIT);
  await writeFile(join(root, HISTORY_FILE), `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
}

/** Back up one Local VM's browser profiles, rotating `latest` into
 * `previous`. Skips a VM with no profiles yet, and one whose profiles have not
 * changed since its last backup. Returns the history entry it wrote. */
export async function backupBrowserProfiles(workspaceDir: string, options: BackupOptions = {}): Promise<BrowserBackupEntry | null> {
  const root = options.root ?? ATOMIC_BACKUP_DIR;
  const now = options.now ?? (() => new Date());
  const source = profilesDir(workspaceDir);
  if (!existsSync(source)) return null;
  const { newest, bytes, files } = await newestChange(source);
  if (files === 0) return null;

  const vm = basename(workspaceDir) === "vm-home" ? "shared" : basename(workspaceDir);
  const dir = join(root, "local-vm", vm);
  const latest = join(dir, "latest");
  const history = await readBackupHistory(root);
  const last = history.findLast((entry) => entry.kind === "local-vm-browser" && entry.vm === vm);
  if (last?.kind === "local-vm-browser" && existsSync(latest) && last.sourceChangedAt >= newest) return null;

  await mkdir(dir, { recursive: true, mode: 0o700 });
  const staging = join(dir, `.incoming-${process.pid}`);
  await rm(staging, { recursive: true, force: true });
  await cp(source, staging, {
    recursive: true,
    verbatimSymlinks: true,
    filter: (path) => !SKIPPED_NAMES.has(basename(path)),
  });
  const previous = join(dir, "previous");
  if (existsSync(latest)) {
    await rm(previous, { recursive: true, force: true });
    await rename(latest, previous);
  }
  await rename(staging, latest);

  const entry: BrowserBackupEntry = { at: now().toISOString(), kind: "local-vm-browser", vm, path: latest, bytes, sourceChangedAt: newest };
  await appendHistory(root, history, entry);
  return entry;
}

/** Keep a copy of an exported workspace backup in workspace/, named by the
 * time it was made. */
export async function saveWorkspaceBackup(file: string, createdAt: string, options: BackupOptions = {}): Promise<BackupHistoryEntry> {
  const root = options.root ?? ATOMIC_BACKUP_DIR;
  const now = options.now ?? (() => new Date());
  const dir = join(root, "workspace");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stamp = createdAt.replace(/\.\d+Z$/, "Z").replace(/:/g, "-");
  const target = join(dir, `Atomic-${stamp}.ombbackup`);
  await copyFile(file, target);
  const entry: BackupHistoryEntry = { at: now().toISOString(), kind: "workspace", path: target, bytes: (await stat(target)).size };
  await appendHistory(root, await readBackupHistory(root), entry);
  return entry;
}

/** What is on disk now, newest first: every workspace backup still there,
 * and each Local VM's `latest` and `previous` copies with the time each was
 * taken. */
export async function listSavedBackups(root = ATOMIC_BACKUP_DIR): Promise<SavedBackup[]> {
  const history = await readBackupHistory(root);
  const saved: SavedBackup[] = [];
  for (const entry of history) {
    if (entry.kind === "workspace" && existsSync(entry.path)) saved.push({ kind: entry.kind, at: entry.at, path: entry.path, bytes: entry.bytes });
  }
  const vms = [...new Set(history.flatMap((entry) => (entry.kind === "local-vm-browser" ? [entry.vm] : [])))];
  for (const vm of vms) {
    const runs = history.filter((entry) => entry.kind === "local-vm-browser" && entry.vm === vm);
    const slots: Array<["latest" | "previous", BackupHistoryEntry | undefined]> = [["latest", runs.at(-1)], ["previous", runs.at(-2)]];
    for (const [slot, entry] of slots) {
      const path = join(root, "local-vm", vm, slot);
      if (entry && existsSync(path)) saved.push({ kind: "local-vm-browser", at: entry.at, path, bytes: entry.bytes, vm, slot });
    }
  }
  return saved.sort((a, b) => b.at.localeCompare(a.at));
}

/** A path inside the backup folder, or null. Resolved through symlinks so a
 * link cannot point a request outside it. */
export function savedBackupPath(path: string, root = ATOMIC_BACKUP_DIR): string | null {
  try {
    const base = realpathSync(root);
    const resolved = realpathSync(path);
    return resolved.startsWith(`${base}${sep}`) ? resolved : null;
  } catch {
    return null;
  }
}

/** A saved workspace backup file that may be imported. */
export function savedWorkspaceBackupFile(path: string, root = ATOMIC_BACKUP_DIR): string | null {
  const resolved = savedBackupPath(path, root);
  if (!resolved || !resolved.endsWith(".ombbackup")) return null;
  const inWorkspace = resolved.startsWith(`${realpathSync(join(root, "workspace"))}${sep}`);
  return inWorkspace && lstatSync(resolved).isFile() ? resolved : null;
}

/** Every Local VM workspace on this computer: the shared one and each per-bot one. */
export async function localVmWorkspaces(dataDir: string): Promise<string[]> {
  const found = [join(dataDir, "vm-home")];
  try {
    for (const entry of await readdir(join(dataDir, "vm-homes"), { withFileTypes: true })) {
      if (entry.isDirectory()) found.push(join(dataDir, "vm-homes", entry.name));
    }
  } catch {
    // No per-bot desktops yet.
  }
  return found.filter((dir) => existsSync(dir));
}

/** Show a backup in Finder (or the platform's file manager), selected. */
export function revealInFileManager(path: string): Promise<void> {
  const [command, args] = process.platform === "darwin" ? ["open", ["-R", path]]
    : process.platform === "win32" ? ["explorer.exe", [`/select,${path}`]]
    : ["xdg-open", [dirname(path)]];
  return new Promise((resolve, reject) => {
    execFile(command, args, { timeout: 10_000 }, (error) => {
      // explorer.exe exits 1 even when it opened the window.
      if (error && process.platform !== "win32") reject(error);
      else resolve();
    });
  });
}
