// Linked repos: the workspace-level registry of git repositories on this
// computer, and the rules that decide which of them a turn works in.
//
// A bot, a group chat and a thread each may carry an ordered list of repo
// ids; the first is the primary. A thread without its own list inherits its
// group's (room threads) or its bot's (bot threads). The primary repo is the
// turn's working folder and is fixed after the thread's first turn, the same
// way a working folder is: engines key their sessions to the folder a thread
// starts in. Additional repos can be added at any time; they reach the
// engine as extra directories (Claude --add-dir, Codex writable roots) and
// are always named in the turn's volatile notes.

/** One git repository the person registered in Settings > Repos. Paths are
 * absolute host paths; the remote URL never carries credentials. */
export interface Repo {
  id: string;
  /** Display name, the folder's basename when added. */
  name: string;
  /** Absolute path of the repository's top-level folder on this computer. */
  path: string;
  /** `git remote get-url origin`, with any user:password@ part removed. */
  remoteUrl: string | null;
  /** The remote's default branch (origin/HEAD), else the branch checked out when read. */
  defaultBranch: string | null;
  addedAt: number;
  /** When remote and branch were last read. */
  refreshedAt?: number;
}

/** A worktree Atomic created for one thread ("Work in its own worktree"). */
export interface ThreadWorktree {
  repoId: string;
  /** Absolute path of the worktree folder (under the app's data folder). */
  path: string;
  branch: string;
  /** The branch the worktree started from, and the pull request base. */
  baseBranch: string;
  createdAt: number;
  /** Set once the person removed the worktree; the branch is kept. */
  removedAt?: number;
}

/** A worktree as Settings and the cleanup prompt list it: the thread it was
 * made for may already be deleted, the worktree stays until removed. */
export interface WorktreeEntry extends ThreadWorktree {
  threadId: string;
  repoName: string;
  repoPath: string;
  /** Who the thread belongs to, for display. */
  owner: { kind: "bot" | "group"; id: string; name: string };
  title: string;
}

export const MAX_LINKED_REPOS = 8;

export type RepoLinkSource = "thread" | "bot" | "group" | "none";

/** The repo list a thread uses: its own, else its parent's. */
export function effectiveRepoIds(
  own: readonly string[] | undefined,
  parent: readonly string[] | undefined,
  parentKind: "bot" | "group",
): { ids: string[]; source: RepoLinkSource } {
  if (own !== undefined) return { ids: [...own], source: "thread" };
  if (parent?.length) return { ids: [...parent], source: parentKind };
  return { ids: [], source: "none" };
}

/** Whether a thread works in its own worktree: its own toggle, else the parent default. */
export function effectiveWorktree(own: boolean | undefined, parentDefault: boolean | undefined): boolean {
  return own ?? parentDefault ?? false;
}

/** Split the effective list into this turn's primary and additional repos.
 * `pinnedPrimary` is undefined before the first turn (the list's first entry
 * becomes primary), a repo id once pinned (that repo stays primary even when
 * the list is reordered or inherited differently), or null for a thread that
 * started without a repo (every linked repo is then additional). */
export function turnRepoOrder(
  ids: readonly string[],
  pinnedPrimary: string | null | undefined,
): { primary: string | null; additional: string[] } {
  const unique = [...new Set(ids)];
  if (pinnedPrimary === undefined) return { primary: unique[0] ?? null, additional: unique.slice(1) };
  if (pinnedPrimary === null) return { primary: null, additional: unique };
  return { primary: pinnedPrimary, additional: unique.filter((id) => id !== pinnedPrimary) };
}

/** A repo id list from a request: an array of distinct known ids, at most
 * MAX_LINKED_REPOS. Returns an error string for anything else. */
export function checkedRepoIds(value: unknown, known: (id: string) => boolean): string[] | string {
  if (!Array.isArray(value)) return "repoIds must be an array of repo ids";
  if (value.length > MAX_LINKED_REPOS) return `link at most ${MAX_LINKED_REPOS} repos`;
  const ids: string[] = [];
  for (const id of value) {
    if (typeof id !== "string" || !/^[\w-]{1,128}$/.test(id)) return "repoIds must be an array of repo ids";
    if (!known(id)) return `no repo with id ${id}; add it in Settings > Repos first`;
    if (ids.includes(id)) return "repoIds lists the same repo twice";
    ids.push(id);
  }
  return ids;
}
