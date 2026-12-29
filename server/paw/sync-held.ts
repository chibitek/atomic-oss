// Which of the person's own PAW files stay on this computer instead of
// syncing with Nexus: repo checkouts and build output that ended up under a
// bot folder (developer/, handoffs/, ...), and files over the 256 KB that
// Nexus accepts for one PAW file. They are left exactly as they are on disk
// and in Nexus; only their sync is skipped.
import { existsSync } from "node:fs";
import { join } from "node:path";

/** Nexus refuses a PAW file larger than this (UTF-8 bytes). */
export const MAX_NEXUS_FILE_BYTES = 256 * 1024;

/** Folder names that hold installed packages or build output, never PAW notes. */
const ARTIFACT_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", "build", "vendor", "coverage"]);
const LOCKFILES: ReadonlySet<string> = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lockb", "bun.lock", "npm-shrinkwrap.json"]);

export const utf8Bytes = (text: string): number => Buffer.byteLength(text, "utf8");

/** True when a folder below the PAW root is a git checkout (holds .git). */
function isCheckout(root: string, parts: readonly string[]): boolean {
  return existsSync(join(root, ...parts, ".git"));
}

/** True for a personal path inside a nested git checkout, inside a package or
 * build folder, a lockfile, or a .bak/.backup copy. The PAW root itself is
 * never treated as a checkout. */
export function isRepoOrBuildPath(root: string, path: string): boolean {
  const parts = path.split("/");
  const name = parts[parts.length - 1]!.toLowerCase();
  if (LOCKFILES.has(name) || name.endsWith(".bak") || name.endsWith(".backup")) return true;
  for (let depth = 1; depth < parts.length; depth++) {
    if (ARTIFACT_DIRS.has(parts[depth - 1]!.toLowerCase())) return true;
    if (isCheckout(root, parts.slice(0, depth))) return true;
  }
  return false;
}

export interface HeldBack {
  /** Files over 256 KB. */
  oversize: string[];
  /** Files in repo checkouts or build output. */
  excluded: string[];
}
