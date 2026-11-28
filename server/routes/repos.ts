// Linked repos (docs/chibitek/README.md, "Linked repos"):
//   GET    /api/repos                                  { repos, worktrees }
//   POST   /api/repos                                  { path }  add a git repository
//   GET    /api/repos/discover?folder=<abs path>       git repos one level under folder (default ~/repos)
//   POST   /api/repos/:id/refresh                      read remote and default branch again
//   DELETE /api/repos/:id                              forget it (the folder is untouched)
//   PATCH  /api/repos/threads/:threadId                { repoIds?: string[] | null, worktree?: boolean | null }
//   POST   /api/repos/threads/:threadId/link           { path } or { repoId }  register if new, then add to the thread's repos
//   GET    /api/repos/github                           repos the signed-in GitHub CLI can reach, and clone jobs
//   POST   /api/repos/github/clone                     { nameWithOwner, threadId? }  clone into ~/repos, register, link
//   GET    /api/repos/worktrees/:threadId              the thread's worktree, its status and whether gh can open a PR
//   POST   /api/repos/worktrees/:threadId/remove       remove it, only when clean
//   POST   /api/repos/worktrees/:threadId/pull-request { confirm: true, title?, body? }  push and open a PR
// Admin-scoped like every route request-auth.ts does not open to clients:
// the desktop and paired Administrator clients only. A bot's internal
// capability token is refused, so a bot cannot link itself to a repo, push a
// branch or open a pull request; those stay the person's clicks.
import type { IncomingMessage } from "node:http";

import type { GitHubRepos } from "../repo-github.ts";
import type { RepoRegistry } from "../repos.ts";
import type { WorktreeStatus } from "../repo-worktrees.ts";
import type { WorktreeEntry } from "../../shared/repos.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface ThreadRepoPatch {
  repoIds?: string[] | null;
  worktree?: boolean | null;
}

export interface RepoRouteDeps {
  registry: RepoRegistry;
  /** The request carries a bot's internal capability token. */
  fromBot?: (req: IncomingMessage) => boolean;
  /** Apply a thread's own repo list or worktree toggle. Returns an error
   * with its status, or the updated thread for the response. */
  setThreadRepos: (threadId: string, patch: ThreadRepoPatch) => { ok: true; thread: unknown } | { ok: false; status: number; error: string };
  /** The repo ids a thread works with now (its own, else its parent's); null for no such thread. */
  threadRepoIds: (threadId: string) => string[] | null;
  github: GitHubRepos;
  /** The worktree has been removed: clear it from the thread record. */
  onWorktreeRemoved?: (threadId: string) => void;
  worktrees: {
    status: (entry: WorktreeEntry) => Promise<WorktreeStatus>;
    remove: (entry: WorktreeEntry) => Promise<{ ok: true } | { ok: false; status: number; error: string }>;
    github: (cwd: string) => Promise<{ available: boolean; authenticated: boolean }>;
    pullRequest: (entry: WorktreeEntry, details: { title?: string; body?: string }) => Promise<{ ok: true; url: string } | { ok: false; status: number; error: string }>;
  };
}

const PATH = "/api/repos";

export function createRepoRoutes(deps: RepoRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, json, readBody }) => {
    if (path !== PATH && !path.startsWith(`${PATH}/`)) return PASS;
    res.setHeader("cache-control", "no-store");
    if (deps.fromBot?.(req)) return json(res, 403, { error: "Bots cannot change linked repos, worktrees or pull requests" });
    const body = async (): Promise<Record<string, unknown>> => {
      const value = await readBody(req);
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
    };

    if (path === PATH) {
      if (method === "GET") return json(res, 200, { repos: deps.registry.list(), worktrees: deps.registry.listWorktrees() });
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const added = await deps.registry.add((await body()).path);
      if (!added.ok) return json(res, added.status, { error: added.error });
      return json(res, 201, { repo: added.repo });
    }
    if (path === `${PATH}/discover`) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const found = await deps.registry.discover(url.searchParams.get("folder") ?? undefined);
      if (!found.ok) return json(res, found.status, { error: found.error });
      return json(res, 200, { folder: found.folder, repos: found.repos, truncated: found.truncated });
    }

    const link = (threadId: string, repoId: string) => {
      const ids = deps.threadRepoIds(threadId);
      if (!ids) return { ok: false as const, status: 404, error: "no such thread" };
      return ids.includes(repoId) ? deps.setThreadRepos(threadId, { repoIds: ids }) : deps.setThreadRepos(threadId, { repoIds: [...ids, repoId] });
    };

    if (path === `${PATH}/github`) {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const listed = await deps.github.list();
      if (!listed.ok) return json(res, listed.status, { error: listed.error, clones: deps.github.clones() });
      return json(res, 200, { repos: listed.repos, clones: listed.clones });
    }
    if (path === `${PATH}/github/clone`) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const input = await body();
      const threadId = typeof input.threadId === "string" && /^[\w-]{1,128}$/.test(input.threadId) ? input.threadId : undefined;
      if (threadId && !deps.threadRepoIds(threadId)) return json(res, 404, { error: "no such thread" });
      const started = await deps.github.clone(input.nameWithOwner, threadId, link);
      if (!started.ok) return json(res, started.status, { error: started.error });
      return json(res, started.job.state === "cloning" ? 202 : started.job.state === "failed" ? 409 : 200, { job: started.job });
    }

    const thread = /^\/api\/repos\/threads\/([\w-]{1,128})(\/link)?$/.exec(path);
    if (thread?.[2]) {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const input = await body();
      let repoId = typeof input.repoId === "string" ? input.repoId : undefined;
      if (!repoId) {
        const ensured = await deps.registry.ensure(input.path);
        if (!ensured.ok) return json(res, ensured.status, { error: ensured.error });
        repoId = ensured.repo.id;
      }
      const result = link(thread[1]!, repoId);
      if (!result.ok) return json(res, result.status, { error: result.error });
      return json(res, 200, { thread: result.thread, repo: deps.registry.get(repoId) ?? null });
    }
    if (thread) {
      if (method !== "PATCH") return json(res, 405, { error: "method not allowed" });
      const input = await body();
      const patch: ThreadRepoPatch = {};
      if (Object.hasOwn(input, "repoIds")) patch.repoIds = input.repoIds as string[] | null;
      if (Object.hasOwn(input, "worktree")) {
        if (input.worktree !== null && typeof input.worktree !== "boolean") return json(res, 400, { error: "worktree must be true, false or null" });
        patch.worktree = input.worktree as boolean | null;
      }
      if (!Object.keys(patch).length) return json(res, 400, { error: "send repoIds and/or worktree" });
      const result = deps.setThreadRepos(thread[1]!, patch);
      if (!result.ok) return json(res, result.status, { error: result.error });
      return json(res, 200, { thread: result.thread });
    }

    const worktree = /^\/api\/repos\/worktrees\/([\w-]{1,128})(?:\/(remove|pull-request))?$/.exec(path);
    if (worktree) {
      const threadId = worktree[1]!;
      const entry = deps.registry.worktree(threadId);
      if (!entry) return json(res, 404, { error: "this thread has no worktree" });
      const action = worktree[2];
      if (!action) {
        if (method !== "GET") return json(res, 405, { error: "method not allowed" });
        const [status, github] = await Promise.all([deps.worktrees.status(entry), deps.worktrees.github(entry.path)]);
        return json(res, 200, { worktree: entry, status, github });
      }
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      if (action === "remove") {
        const removed = await deps.worktrees.remove(entry);
        if (!removed.ok) return json(res, removed.status, { error: removed.error });
        deps.registry.forgetWorktree(threadId);
        deps.onWorktreeRemoved?.(threadId);
        return json(res, 200, { removed: true });
      }
      const input = await body();
      // Pushing is outward and visible to others: it happens only on the
      // person's click, which the client proves by sending confirm: true.
      if (input.confirm !== true) return json(res, 400, { error: "Opening a pull request pushes the branch. Confirm it in Atomic first (confirm: true)." });
      const title = typeof input.title === "string" ? input.title.slice(0, 200) : undefined;
      const prBody = typeof input.body === "string" ? input.body.slice(0, 20_000) : undefined;
      const opened = await deps.worktrees.pullRequest(entry, { title, body: prBody });
      if (!opened.ok) return json(res, opened.status, { error: opened.error });
      return json(res, 200, { url: opened.url });
    }

    const one = /^\/api\/repos\/([\w-]{1,128})(\/refresh)?$/.exec(path);
    if (one) {
      const id = one[1]!;
      if (one[2]) {
        if (method !== "POST") return json(res, 405, { error: "method not allowed" });
        const refreshed = await deps.registry.refresh(id);
        if (!refreshed.ok) return json(res, refreshed.status, { error: refreshed.error });
        return json(res, 200, { repo: refreshed.repo });
      }
      if (method !== "DELETE") return json(res, 405, { error: "method not allowed" });
      if (!deps.registry.remove(id)) return json(res, 404, { error: "no such repo" });
      return json(res, 200, { removed: true });
    }
    return json(res, 404, { error: "not found" });
  };
}
