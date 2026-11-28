// Which linked repos a turn works in, and what the bot is told about them.
// Pure: the dispatch paths in index.ts read the store and the registry and
// hand the values in; the rules live here so direct and room turns cannot
// drift apart. See shared/repos.ts for the inheritance and first-turn rules.
import { existsSync } from "node:fs";

import {
  MAX_LINKED_REPOS, checkedRepoIds, effectiveRepoIds, effectiveWorktree, turnRepoOrder,
  type Repo, type RepoLinkSource, type ThreadWorktree,
} from "../shared/repos.ts";

export interface RepoThreadState {
  /** The thread's own list and worktree choice. */
  repoIds?: string[];
  worktree?: boolean;
  repoPrimary?: string | null;
  worktreeInfo?: ThreadWorktree;
}

export interface RepoParentState {
  kind: "bot" | "group";
  repoIds?: string[];
  worktreeDefault?: boolean;
}

export interface TurnRepoPlan {
  source: RepoLinkSource;
  /** The primary repo, when the thread has one (pinned or about to be). */
  primary: Repo | null;
  /** Additional repos whose folders exist, primary excluded. */
  additional: Repo[];
  /** Ids linked but no longer in Settings > Repos, or whose folder is gone. */
  unavailable: string[];
  /** Pin the primary on this turn (the thread's first). */
  pinPrimary: boolean;
  /** Create the thread's worktree on this turn. */
  createWorktree: boolean;
  /** The worktree this thread already has. */
  worktree?: ThreadWorktree;
}

/** Plan one turn. `started` is true when the thread has already pinned its
 * working folder (it ran before), whether or not it had repos then. */
export function planTurnRepos(
  thread: RepoThreadState,
  parent: RepoParentState,
  started: boolean,
  lookup: (id: string) => Repo | undefined,
): TurnRepoPlan {
  const { ids, source } = effectiveRepoIds(thread.repoIds, parent.repoIds, parent.kind);
  // A thread that ran before repos were linked started without one: every
  // repo linked now is additional, and its folder stays where it was.
  const pinned = thread.repoPrimary !== undefined ? thread.repoPrimary : started ? null : undefined;
  const order = turnRepoOrder(ids, pinned);
  const unavailable: string[] = [];
  const usable = (id: string): Repo | undefined => {
    const repo = lookup(id);
    if (!repo || !existsSync(repo.path)) {
      unavailable.push(id);
      return undefined;
    }
    return repo;
  };
  const primary = order.primary ? usable(order.primary) ?? null : null;
  const additional = order.additional.map(usable).filter((repo): repo is Repo => Boolean(repo));
  const pinPrimary = thread.repoPrimary === undefined;
  const wantsWorktree = effectiveWorktree(thread.worktree, parent.worktreeDefault);
  return {
    source,
    primary,
    additional,
    unavailable,
    pinPrimary,
    createWorktree: pinPrimary && !started && Boolean(primary) && wantsWorktree && !thread.worktreeInfo,
    ...(thread.worktreeInfo && !thread.worktreeInfo.removedAt ? { worktree: thread.worktreeInfo } : {}),
  };
}

/** A thread's own repo list or worktree toggle, checked against the
 * first-turn rule. Returns the patch to record, or an error with status. */
export function checkedThreadRepoPatch(
  thread: RepoThreadState,
  started: boolean,
  patch: { repoIds?: unknown; worktree?: boolean | null },
  known: (id: string) => boolean,
): { ok: true; patch: { repoIds?: string[] | null; worktree?: boolean | null } } | { ok: false; status: number; error: string } {
  const out: { repoIds?: string[] | null; worktree?: boolean | null } = {};
  const pinned = thread.repoPrimary !== undefined ? thread.repoPrimary : started ? null : undefined;
  if (patch.repoIds !== undefined) {
    if (patch.repoIds === null) {
      out.repoIds = null;
    } else {
      const ids = checkedRepoIds(patch.repoIds, known);
      if (typeof ids === "string") return { ok: false, status: 400, error: ids };
      if (typeof pinned === "string" && ids[0] !== pinned) {
        return { ok: false, status: 409, error: "This thread's primary repo is fixed after its first turn. Keep it first, or start a new thread to work in another repo. You can still add or remove other repos." };
      }
      out.repoIds = ids;
    }
  }
  if (patch.worktree !== undefined) {
    if (pinned !== undefined && (patch.worktree ?? undefined) !== thread.worktree) {
      return { ok: false, status: 409, error: "The worktree choice is fixed after the thread's first turn. Start a new thread to change it." };
    }
    out.worktree = patch.worktree;
  }
  return { ok: true, patch: out };
}

/** The repo list a delegated thread gets (delegate_bot, start_thread,
 * coordinate_bots): the ids the tool call named, else the delegator's.
 * A thread that already has its own list keeps it, and one whose primary
 * is pinned keeps that primary first. Undefined means leave it alone. */
export function delegatedThreadRepoIds(target: RepoThreadState, started: boolean, ids: readonly string[] | undefined): string[] | undefined {
  if (ids === undefined || target.repoIds !== undefined) return undefined;
  const pinned = target.repoPrimary !== undefined ? target.repoPrimary : started ? null : undefined;
  const next = typeof pinned === "string" ? [pinned, ...ids.filter((id) => id !== pinned)] : [...ids];
  return [...new Set(next)].slice(0, MAX_LINKED_REPOS);
}

export type RepoPlace = "host" | "vm" | "cloud-computer" | "cloud-run";

/** The volatile "Linked repos" note. Empty when nothing is linked. */
export function repoPromptSection(plan: Pick<TurnRepoPlan, "primary" | "additional" | "worktree">, place: RepoPlace, cwd: string | undefined): string {
  if (!plan.primary && !plan.additional.length) return "";
  const describe = (repo: Repo) => `${repo.name} [repo id: ${repo.id}] at ${repo.path}${repo.defaultBranch ? ` (default branch ${repo.defaultBranch})` : ""}`;
  if (place === "cloud-run") {
    const names = [plan.primary, ...plan.additional].filter((repo): repo is Repo => Boolean(repo)).map((repo) => repo.name).join(", ");
    return `\n\nLinked repos: ${names}. They are folders on the person's computer and this run happens on a cloud computer, where they are not mounted. Say so if the task needs them.`;
  }
  const lines: string[] = [];
  if (plan.primary) {
    const worktree = plan.worktree && plan.worktree.repoId === plan.primary.id ? plan.worktree : undefined;
    lines.push(worktree
      ? `- Primary: ${plan.primary.name} [repo id: ${plan.primary.id}]. You work in its git worktree at ${worktree.path} on branch ${worktree.branch} (based on ${worktree.baseBranch}); the main checkout at ${plan.primary.path} belongs to the person, leave it alone.`
      : `- Primary: ${describe(plan.primary)}${cwd && cwd === plan.primary.path ? ", your working folder" : ""}.`);
  }
  for (const repo of plan.additional) lines.push(`- Also linked: ${describe(repo)}.`);
  const where = place === "vm"
    ? " These folders are on the person's computer: the Local VM does not have them mounted, so work on them with your own shell and file tools, not the computer tools."
    : place === "cloud-computer"
      ? " These folders are on the person's computer: the cloud computer does not have them mounted, so work on them with your own shell and file tools, not the computer tools."
      : "";
  return `\n\nLinked repos for this conversation (git repositories on the person's computer):\n${lines.join("\n")}\nYou may read and edit files in every linked repo. Do not push, merge or rewrite history unless the person asks. Work you hand to a teammate or a new thread gets these repos unless you pass other repo_ids.${where}`;
}
