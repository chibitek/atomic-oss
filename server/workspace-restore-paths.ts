// Moving a workspace to another computer: the person's home folder, user
// name and data folder can all differ there. Every absolute path the backup
// recorded is rebased by an explicit old-root prefix, never by free-form text
// search, and whatever still points nowhere on this computer is reported.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, win32 } from "node:path";

/** Old root, new root; the first matching pair wins (data folder before home). */
export type PathPairs = ReadonlyArray<readonly [string, string]>;

export function validRelative(path: string): boolean {
  return !!path && path.length <= 4096 && !isAbsolute(path) && !/[\\\0:]/.test(path) &&
    path.split("/").every((part) => !!part && part !== "." && part !== ".." && !/[. ]$/.test(part) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

export function absolutePath(value: string): boolean {
  return posix.isAbsolute(value) || win32.isAbsolute(value);
}

/** Pairs for a restore: data folder first, then the home folder, skipping
 * no-op pairs and a source home that is a filesystem root. */
export function restorePathPairs(source: { dataDir: string; home?: string }, target: { dataDir: string; home: string }): PathPairs {
  const pairs: Array<readonly [string, string]> = [[source.dataDir, target.dataDir]];
  if (source.home && source.home.replaceAll("\\", "/").replace(/\/$/, "").includes("/")) pairs.push([source.home, target.home]);
  return pairs.filter(([from, to]) => from !== to);
}

export function rebasePath(value: string, pairs: PathPairs): string {
  // Normalize Windows separators without interpreting unrelated external paths.
  const normalized = value.replaceAll("\\", "/");
  for (const [source, destination] of pairs) {
    const original = source.replaceAll("\\", "/").replace(/\/$/, "");
    if (!original || (normalized !== original && !normalized.startsWith(`${original}/`))) continue;
    const suffix = normalized.slice(original.length).replace(/^\//, "");
    if (suffix && !validRelative(suffix)) return value;
    return suffix ? join(destination, suffix) : destination;
  }
  return value;
}

const PATH_KEYS = new Set(["cwd", "pinnedCwd", "workspace", "configDir", "profileDirectory", "agentDir", "dataDir", "home", "cli", "path", "filePath", "localPath"]);

/** Rebase every known path field in place. With `unresolved`, an absolute
 * path that `exists` cannot find after rebasing is collected for the report. */
export function rebaseFields(value: unknown, pairs: PathPairs, unresolved?: { exists: (path: string) => boolean; paths: Set<string> }): void {
  if (Array.isArray(value)) { for (const item of value) rebaseFields(item, pairs, unresolved); return; }
  if (!value || typeof value !== "object") return;
  const fields = value as Record<string, unknown>;
  for (const [key, item] of Object.entries(fields)) {
    if (PATH_KEYS.has(key) && typeof item === "string") {
      fields[key] = rebasePath(item, pairs);
      const next = fields[key] as string;
      if (unresolved && absolutePath(next) && !unresolved.exists(next)) unresolved.paths.add(next);
    } else if (item && typeof item === "object") rebaseFields(item, pairs, unresolved);
  }
}

/** Notes, SOUL.md, memory and skills mention folders as `<old home>/...`.
 * Only that exact prefix followed by a separator is rewritten, in one pass so
 * a new root that contains an old one is never rewritten twice. */
export function rebaseText(text: string, pairs: PathPairs): string {
  const roots = new Map<string, string>(pairs.map(([from, to]) => [`${from.replace(/[\\/]$/, "")}/`, `${to.replace(/[\\/]$/, "")}/`] as const)
    .filter(([from]) => from.length > 2));
  if (!roots.size) return text;
  const pattern = new RegExp([...roots.keys()].sort((a, b) => b.length - a.length).map((root) => root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"), "g");
  return text.replace(pattern, (root) => roots.get(root)!);
}

const TEXT_FILE = /\.(?:md|json|toml)$/;
const MAX_REWRITE_BYTES = 16 * 1024 ** 2;
/** Rewrite home-relative paths inside a restored copy: text files under the
 * bot, skill and provider folders, and the per-folder project directories
 * Claude Code keeps under a provider home (`.../projects/<encoded path>`).
 * Project code under task workspaces is the person's own and is left alone. */
export function rebaseTree(root: string, pairs: PathPairs): void {
  const visit = (directory: string, depth: number) => {
    for (const name of readdirSync(directory)) {
      const path = join(directory, name);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        if (name === "projects" && relative(root, path).startsWith("providers")) renameProjectDirs(path, pairs);
        if (depth < 12) visit(path, depth + 1);
      } else if (stat.isFile() && TEXT_FILE.test(name) && stat.size <= MAX_REWRITE_BYTES) {
        const text = readFileSync(path, "utf8");
        const next = rebaseText(text, pairs);
        if (next !== text) writeFileSync(path, next, { mode: stat.mode & 0o777 });
      }
    }
  };
  for (const top of ["workspaces", "skills", "providers"]) if (existsSync(join(root, top)) && lstatSync(join(root, top)).isDirectory()) visit(join(root, top), 0);
}
function renameProjectDirs(projects: string, pairs: PathPairs): void {
  for (const name of readdirSync(projects)) {
    for (const [from, to] of pairs) {
      const prefix = encodedProjectDir(from.replace(/[\\/]$/, ""));
      if (name !== prefix && !name.startsWith(`${prefix}-`)) continue;
      const next = encodedProjectDir(to.replace(/[\\/]$/, "")) + name.slice(prefix.length);
      if (!existsSync(join(projects, next))) renameSync(join(projects, name), join(projects, next));
      break;
    }
  }
}

export type WorkspaceLink = { path: string; target: string };
/** Recreate recorded symbolic links in a restored copy. Absolute targets are
 * rebased; a relative target may not climb out of the data folder. Links
 * whose target is missing here are still made, and reported. */
export function restoreLinks(root: string, dataDir: string, links: readonly WorkspaceLink[], pairs: PathPairs, unresolved: Set<string>): string[] {
  const skipped: string[] = [];
  for (const link of links) {
    const target = absolutePath(link.target) ? rebasePath(link.target, pairs) : link.target;
    const resolved = absolutePath(target) ? target : resolve(dataDir, dirname(link.path), target);
    const inside = relative(resolve(dataDir), resolved);
    const outside = inside === ".." || inside.startsWith("../") || inside.startsWith("..\\") || isAbsolute(inside);
    if (outside && !absolutePath(target)) { skipped.push(link.path); continue; }
    // ponytail: plain symlinks; Windows directory links need Developer Mode or a junction.
    symlinkSync(target, join(root, link.path));
    if (!existsSync(outside ? resolved : join(root, inside))) unresolved.add(resolved);
  }
  return skipped;
}

/** The origin a clean, fully pushed checkout can be cloned from again, or
 * null when anything in it exists only here (changes, unpushed commits, a
 * branch without upstream, stashes) and it must travel in the backup. */
export function reclonableCheckout(directory: string): string | null {
  const remote = checkoutRemote(directory);
  if (!remote) return null;
  try {
    const git = (...args: string[]) => execFileSync("git", ["-C", directory, ...args], { encoding: "utf8", timeout: 30_000, stdio: ["ignore", "pipe", "ignore"] });
    const lines = git("status", "--porcelain=v1", "--branch").trimEnd().split("\n");
    if (lines.length !== 1 || !/^## \S+\.\.\.\S+(?: \[behind \d+\])?$/.test(lines[0]!)) return null;
    return git("stash", "list").trim() ? null : remote;
  } catch { return null; }
}

/** Claude Code names its per-folder project directories after the folder
 * path with every non-alphanumeric character turned into "-". */
export function encodedProjectDir(path: string): string {
  return path.replace(/[^A-Za-z0-9]/g, "-");
}

/** The origin a project checkout can be cloned from again, or null when it
 * has none and so must travel inside the backup. Worktrees keep `.git` as a
 * file naming their real git folder; its `commondir` holds the config. */
export function checkoutRemote(directory: string): string | null {
  try {
    let gitDir = join(directory, ".git");
    if (!readdirSync(directory).includes(".git")) return null;
    try { readdirSync(gitDir); } catch {
      const pointer = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, "utf8"))?.[1]?.trim();
      if (!pointer) return null;
      gitDir = isAbsolute(pointer) ? pointer : join(directory, pointer);
      const common = join(gitDir, "commondir");
      if (existsSync(common)) {
        const shared = readFileSync(common, "utf8").trim();
        gitDir = isAbsolute(shared) ? shared : join(gitDir, shared);
      }
    }
    const config = readFileSync(join(gitDir, "config"), "utf8");
    return /\[remote "origin"\][^[]*?\burl\s*=\s*(\S+)/.exec(config)?.[1] ?? null;
  } catch { return null; }
}
