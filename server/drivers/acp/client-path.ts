// Which files an ACP engine may read or write through Atomic (fs/read_text_file
// and fs/write_text_file, which engines show as client_view_file and
// view_file).
//
// An engine's own shell reaches wherever the person lets it: on Full access
// anywhere, otherwise behind an approval. These client file calls used to be
// fenced to the turn's working folder in every mode, so a bot on Full access
// could read ~/repos with a shell command but not with the file tools, and was
// pushed onto the shell for every read. The fence now follows the permission:
//   Full access  any absolute path, the same reach as the engine's shell
//   otherwise    the working folder, the turn's linked folders (the repos the
//                person linked to the thread) and the bot's configured
//                workspace, and nothing outside them
import { lstat, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path";

export interface ClientPathScope {
  /** Folders the session may use when it is not on Full access. */
  roots: readonly string[];
  /** Full access: the engine's shell already reaches every path. */
  unrestricted: boolean;
}

/** True when `target` is `root` or sits under it. */
function within(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || !(rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel));
}

/** The path as it will really be touched: the nearest existing ancestor is
 * resolved through symlinks and the rest is appended. */
async function realTarget(requested: string): Promise<string> {
  const suffix = [basename(requested)];
  let ancestor = dirname(requested);
  while (!(await lstat(ancestor).catch(() => null))) {
    const parent = dirname(ancestor);
    if (parent === ancestor) throw new Error("ACP file path has no accessible parent.");
    suffix.unshift(basename(ancestor));
    ancestor = parent;
  }
  return resolve(await realpath(ancestor), ...suffix);
}

export function describeClientRoots(roots: readonly string[]): string {
  return roots.length ? roots.join(", ") : "none";
}

/** The path to touch, or an error that says what is allowed and how to widen it. */
export async function resolveClientPath(requestPath: unknown, scope: ClientPathScope): Promise<string> {
  if (typeof requestPath !== "string" || !isAbsolute(requestPath)) {
    throw new Error("ACP file paths must be absolute.");
  }
  const requested = resolve(requestPath);
  if (scope.unrestricted) return realTarget(requested);

  const roots = [...new Set(scope.roots.filter((root) => isAbsolute(root)).map((root) => resolve(root)))];
  for (const root of roots) {
    if (!within(root, requested)) continue;
    const workspace = await realpath(root).catch(() => root);
    const candidate = await realTarget(requested);
    if (!within(workspace, candidate)) continue;
    const existing = await lstat(candidate).catch(() => null);
    if (existing?.isSymbolicLink()) throw new Error("ACP file path cannot be a symbolic link.");
    return candidate;
  }
  throw new Error(
    "ACP file path is outside the session workspace (" + describeClientRoots(roots) + "). " +
    "Atomic opens other folders to file tools only on Full access; ask the person to switch this bot to Full access or to link the folder to the thread. Do not retry this path.",
  );
}
