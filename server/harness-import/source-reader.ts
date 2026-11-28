// Allowlisted, read-only access to a harness backup.
//
// A backup carries conversation stores, memory, voice data and audit logs
// next to the few files an import needs. The reader refuses every path that
// is not on the allowlist before touching the filesystem, so a new sensitive
// file type in a future backup stays unread by default.
import * as nodeFs from "node:fs";
import { join, relative, resolve, sep } from "node:path";

/** The subset of node:fs the reader uses; tests pass a recording wrapper. */
export interface ReaderFs {
  lstatSync: typeof nodeFs.lstatSync;
  readdirSync: typeof nodeFs.readdirSync;
  readFileSync: typeof nodeFs.readFileSync;
  realpathSync: typeof nodeFs.realpathSync;
}

const MAX_FILE_BYTES = 512 * 1024;
/** A bot's monthly memory log can run to megabytes; nothing else should. */
export const MAX_MEMORY_FILE_BYTES = 8 * 1024 * 1024;

export interface SourceReader {
  root: string;
  /** Read one allowlisted file as UTF-8, or null when it does not exist. */
  readText(path: string, options?: { maxBytes?: number }): string | null;
  /** Names of the entries in an allowlisted directory, sorted. */
  list(path: string, kind: "file" | "dir"): string[];
  exists(path: string): boolean;
  /** An allowlisted regular file's absolute path and size, or null when it
   * does not exist. For callers that hand the file to another reader
   * (node:sqlite) after the same symlink and containment checks. */
  stat(path: string): { absolute: string; size: number } | null;
  /** Read one allowlisted file as bytes, or null when it does not exist. */
  readBytes(path: string, options: { maxBytes: number }): Buffer | null;
}

export interface Allowlist {
  files: RegExp[];
  dirs: RegExp[];
}

function normalize(path: string): string {
  if (path.includes("\0") || path.includes("\\")) throw new Error("Refused an unsafe backup path");
  const parts = path.split("/").filter((part) => part.length > 0);
  if (parts.some((part) => part === "." || part === "..")) throw new Error("Refused an unsafe backup path");
  return parts.join("/");
}

export function createSourceReader(root: string, allowlist: Allowlist, fs: ReaderFs = nodeFs): SourceReader {
  const absoluteRoot = resolve(root);
  const realRoot = fs.realpathSync(absoluteRoot);

  const allowed = (path: string, kind: "file" | "dir") =>
    (kind === "file" ? allowlist.files : allowlist.dirs).some((pattern) => pattern.test(path));

  const guard = (path: string, kind: "file" | "dir"): string => {
    const clean = normalize(path);
    if (!allowed(clean, kind)) throw new Error(`Refused to read a path outside the import allowlist: ${clean}`);
    return join(absoluteRoot, clean);
  };

  /** No symlinks anywhere on the way down: a linked profile.json could
   * otherwise point at a conversation store. */
  const statInside = (absolute: string): nodeFs.Stats | null => {
    const rel = relative(absoluteRoot, absolute);
    let current = absoluteRoot;
    // The root itself: a Hermes home keeps its instructions at the top level.
    let stat: nodeFs.Stats | null = rel ? null : fs.lstatSync(realRoot);
    for (const part of rel.split(sep).filter(Boolean)) {
      current = join(current, part);
      try {
        stat = fs.lstatSync(current);
      } catch {
        return null;
      }
      if (stat.isSymbolicLink()) throw new Error(`Refused to follow a symbolic link in the backup: ${relative(absoluteRoot, current)}`);
    }
    const real = fs.realpathSync(absolute);
    if (real !== realRoot && !real.startsWith(realRoot + sep)) throw new Error("Refused a path that leaves the backup");
    return stat;
  };

  return {
    root: absoluteRoot,
    readText(path, options = {}) {
      const absolute = guard(path, "file");
      const stat = statInside(absolute);
      if (!stat) return null;
      if (!stat.isFile()) throw new Error(`Expected a file in the backup: ${normalize(path)}`);
      if (stat.size > (options.maxBytes ?? MAX_FILE_BYTES)) throw new Error(`Backup file is too large to import: ${normalize(path)}`);
      return fs.readFileSync(absolute, "utf8");
    },
    list(path, kind) {
      const absolute = guard(path, "dir");
      const stat = statInside(absolute);
      if (!stat?.isDirectory()) return [];
      return fs
        .readdirSync(absolute, { withFileTypes: true })
        .filter((entry) => (kind === "dir" ? entry.isDirectory() : entry.isFile()))
        .map((entry) => entry.name)
        .sort();
    },
    exists(path) {
      const absolute = guard(path, "file");
      return statInside(absolute)?.isFile() ?? false;
    },
    stat(path) {
      const absolute = guard(path, "file");
      const stat = statInside(absolute);
      return stat?.isFile() ? { absolute, size: stat.size } : null;
    },
    readBytes(path, options) {
      const absolute = guard(path, "file");
      const stat = statInside(absolute);
      if (!stat) return null;
      if (!stat.isFile()) throw new Error(`Expected a file in the backup: ${normalize(path)}`);
      if (stat.size > options.maxBytes) throw new Error(`Backup file is too large to import: ${normalize(path)}`);
      return fs.readFileSync(absolute);
    },
  };
}
