// Linked repos on the client: the Settings > Repos list and the worktrees
// Atomic made for threads, shared by Settings, the thread header's repo
// picker, bot settings and group chat settings. One fetch, then kept current
// by the server's "repos" frames (Administrator streams only).
import { useEffect, useSyncExternalStore } from "react";

import { api } from "@/state/store";
import { effectiveRepoIds, type Repo, type RepoLinkSource, type WorktreeEntry } from "../../shared/repos";

export type { Repo, RepoLinkSource, ThreadWorktree, WorktreeEntry } from "../../shared/repos";
export { MAX_LINKED_REPOS } from "../../shared/repos";

type Snapshot = { repos: Repo[] | null; worktrees: WorktreeEntry[]; error: string | null };

let cached: Snapshot = { repos: null, worktrees: [], error: null };
let inflight: Promise<Snapshot> | null = null;
let generation = 0;
const listeners = new Set<() => void>();
const snapshot = () => cached;
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const notify = () => { for (const listener of listeners) listener(); };

/** An authoritative list: a live frame or a route's answer. */
export function publishRepos(next: { repos: Repo[]; worktrees?: WorktreeEntry[] }): void {
  generation += 1;
  inflight = null;
  cached = { repos: next.repos, worktrees: next.worktrees ?? cached.worktrees, error: null };
  notify();
}

export function loadRepos(force = false): Promise<Snapshot> {
  if (!force && cached.repos && !cached.error) return Promise.resolve(cached);
  if (!force && inflight) return inflight;
  const requestGeneration = ++generation;
  inflight = api<{ repos: Repo[]; worktrees: WorktreeEntry[] }>("/api/repos")
    .then((result) => {
      if (requestGeneration === generation) publishRepos(result);
      return cached;
    })
    .catch((error) => {
      if (requestGeneration === generation) {
        cached = { ...cached, error: error instanceof Error ? error.message : String(error) };
        notify();
      }
      return cached;
    })
    .finally(() => {
      if (requestGeneration === generation) inflight = null;
    });
  return inflight;
}

/** The registry, or repos: null until the first load settles. */
export function useRepos(): Snapshot & { refresh: () => Promise<Snapshot> } {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    void loadRepos();
  }, []);
  return { ...current, refresh: () => loadRepos(true) };
}

/** A thread's effective list and where it comes from, for the chips. */
export function threadRepoLinks(
  thread: { repoIds?: string[]; repoPrimary?: string | null } | undefined,
  parent: { repoIds?: string[] } | undefined,
  parentKind: "bot" | "group",
): { ids: string[]; source: RepoLinkSource } {
  const { ids, source } = effectiveRepoIds(thread?.repoIds, parent?.repoIds, parentKind);
  const pinned = thread?.repoPrimary;
  // A pinned primary always shows first, the way the turn uses it.
  if (typeof pinned === "string" && ids.includes(pinned)) return { ids: [pinned, ...ids.filter((id) => id !== pinned)], source };
  return { ids, source };
}

/** Move one id up or down; a pinned primary never moves. */
export function reorderRepoIds(ids: readonly string[], index: number, delta: -1 | 1, pinnedPrimary?: string | null): string[] {
  const target = index + delta;
  if (target < 0 || target >= ids.length) return [...ids];
  if (typeof pinnedPrimary === "string" && (ids[index] === pinnedPrimary || ids[target] === pinnedPrimary)) return [...ids];
  const next = [...ids];
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

// ── worktree cleanup after archive or delete ──────────────────────────────
// The store's side effects call offerWorktreeCleanup once a thread is
// archived or deleted; the prompt mounted in App shows it only when the
// thread really has a worktree (it asks the server, which keeps worktrees
// past their thread).
const cleanupListeners = new Set<(threadId: string) => void>();

export function offerWorktreeCleanup(threadId: string): void {
  const known = cached.worktrees.some((entry) => entry.threadId === threadId);
  // Without a loaded list (a paired client, or Settings never opened), ask anyway.
  if (cached.repos && !known) return;
  for (const listener of cleanupListeners) listener(threadId);
}

export function onWorktreeCleanupOffer(listener: (threadId: string) => void): () => void {
  cleanupListeners.add(listener);
  return () => { cleanupListeners.delete(listener); };
}
