// /api/repos over a real HTTP server: add and list, a non-git folder
// refused, a bot's capability token refused on every route, a thread's own
// links, and a pull request that never pushes without the person's explicit
// confirmation.
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { json, readBody } from "../harness/http.ts";
import { RepoRegistry } from "../repos.ts";
import { createThreadWorktree, openPullRequest, removeThreadWorktree, worktreeStatus, type CommandRunner } from "../repo-worktrees.ts";
import { makeRepo } from "../testing/git-repo.ts";
import { GitHubRepos } from "../repo-github.ts";
import { createRepoRoutes, type ThreadRepoPatch } from "./repos.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "repos-api-")));
});

async function serve() {
  const registry = new RepoRegistry(join(root, "repos.json"));
  const commands: string[] = [];
  const runner: CommandRunner = async (command, args) => {
    commands.push(`${command} ${args.join(" ")}`);
    return { code: 0, stdout: command === "gh" && args[0] === "pr" ? "https://github.com/a/b/pull/1\n" : "", stderr: "" };
  };
  const threadPatches: Array<{ threadId: string; patch: ThreadRepoPatch }> = [];
  const routes = [createRepoRoutes({
    registry,
    github: new GitHubRepos(registry, runner, join(root, "clones")),
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    threadRepoIds: (threadId) => threadId === "thread-1" ? threadPatches.at(-1)?.patch.repoIds ?? [] : null,
    setThreadRepos: (threadId, patch) => {
      if (threadId !== "thread-1") return { ok: false, status: 404, error: "no such thread" };
      threadPatches.push({ threadId, patch });
      return { ok: true, thread: { threadId, ...patch } };
    },
    worktrees: {
      status: (entry) => worktreeStatus(entry),
      remove: (entry) => removeThreadWorktree(entry),
      github: async () => ({ available: true, authenticated: true }),
      pullRequest: (entry, details) => openPullRequest(entry, details, runner),
    },
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, {
      req, res, url, path: url.pathname, method: req.method ?? "GET",
      auth: { kind: "loopback", scopes: ["admin", "client"] }, json, readBody,
    });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
    fetch(`${base}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
  return { registry, send, commands, threadPatches };
}

describe("/api/repos/threads/:id/link", () => {
  it("registers a path when new and appends it to the thread's repos; a known id appends too", async () => {
    const { registry, send, threadPatches } = await serve();
    const first = makeRepo(root, "api");
    const linked = await send("POST", "/api/repos/threads/thread-1/link", { path: first });
    expect(linked.status).toBe(200);
    const body = await linked.json() as { repo: { id: string; path: string }; thread: { repoIds: string[] } };
    expect(body.repo.path).toBe(first);
    expect(body.thread.repoIds).toEqual([body.repo.id]);
    expect(registry.list()).toHaveLength(1);

    const second = (await registry.add(makeRepo(root, "web")));
    if (!second.ok) throw new Error(second.error);
    const again = await send("POST", "/api/repos/threads/thread-1/link", { repoId: second.repo.id });
    expect(again.status).toBe(200);
    expect(threadPatches.at(-1)?.patch.repoIds).toEqual([body.repo.id, second.repo.id]);

    // Linking the same repo twice changes nothing; a non-git folder and an unknown thread are refused.
    const same = await send("POST", "/api/repos/threads/thread-1/link", { path: first });
    expect(same.status).toBe(200);
    expect(threadPatches.at(-1)?.patch.repoIds).toEqual([body.repo.id, second.repo.id]);
    mkdirSync(join(root, "plain"));
    expect((await send("POST", "/api/repos/threads/thread-1/link", { path: join(root, "plain") })).status).toBe(400);
    expect((await send("POST", "/api/repos/threads/thread-9/link", { repoId: second.repo.id })).status).toBe(404);
    expect((await send("POST", "/api/repos/threads/thread-1/link", { path: first }, { authorization: "Bearer bot-token" })).status).toBe(403);
  });

  it("refuses a clone for an unknown thread or a bad name before running gh", async () => {
    const { send, commands } = await serve();
    expect((await send("POST", "/api/repos/github/clone", { nameWithOwner: "chibitek/atomic", threadId: "thread-9" })).status).toBe(404);
    expect((await send("POST", "/api/repos/github/clone", { nameWithOwner: "nope" })).status).toBe(400);
    expect(commands.some((command) => command.includes("repo clone"))).toBe(false);
  });
});

describe("/api/repos", () => {
  it("adds, lists, refreshes and removes a repo; refuses a non-git folder", async () => {
    const { send } = await serve();
    const repoPath = makeRepo(root, "api", { remote: "https://github.com/chibitek/api.git" });
    const plain = join(root, "plain");
    mkdirSync(plain);
    const refused = await send("POST", "/api/repos", { path: plain });
    expect(refused.status).toBe(400);
    expect(((await refused.json()) as any).error).toContain("not a git repository");

    const added = await send("POST", "/api/repos", { path: repoPath });
    expect(added.status).toBe(201);
    const { repo } = (await added.json()) as any;
    expect(repo).toMatchObject({ name: "api", remoteUrl: "https://github.com/chibitek/api.git", defaultBranch: "main" });
    expect(await (await send("GET", "/api/repos")).json()).toMatchObject({ repos: [{ id: repo.id }], worktrees: [] });
    expect((await send("POST", `/api/repos/${repo.id}/refresh`)).status).toBe(200);
    const discovered = (await (await send("GET", `/api/repos/discover?folder=${encodeURIComponent(root)}`)).json()) as any;
    expect(discovered.repos).toEqual([expect.objectContaining({ name: "api", repoId: repo.id })]);
    expect((await send("DELETE", `/api/repos/${repo.id}`)).status).toBe(200);
    expect((await send("DELETE", `/api/repos/${repo.id}`)).status).toBe(404);
  });

  it("refuses a bot's capability token on every repo route", async () => {
    const { send, registry } = await serve();
    const bot = { authorization: "Bearer bot-token" };
    for (const [method, path, body] of [
      ["GET", "/api/repos"], ["POST", "/api/repos", { path: root }], ["GET", "/api/repos/discover"],
      ["PATCH", "/api/repos/threads/thread-1", { repoIds: [] }], ["POST", "/api/repos/worktrees/thread-1/pull-request", { confirm: true }],
    ] as const) {
      const response = await send(method, path, body, bot);
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    expect(registry.list()).toEqual([]);
  });

  it("sets a thread's own links and worktree choice", async () => {
    const { send, threadPatches } = await serve();
    expect((await send("PATCH", "/api/repos/threads/thread-1", { repoIds: ["a"], worktree: true })).status).toBe(200);
    expect(threadPatches).toEqual([{ threadId: "thread-1", patch: { repoIds: ["a"], worktree: true } }]);
    expect((await send("PATCH", "/api/repos/threads/thread-1", { worktree: "yes" })).status).toBe(400);
    expect((await send("PATCH", "/api/repos/threads/thread-1", {})).status).toBe(400);
    expect((await send("PATCH", "/api/repos/threads/nope", { repoIds: null })).status).toBe(404);
  });

  it("opens a pull request only with an explicit confirmation, and removes a clean worktree", async () => {
    const { send, registry, commands } = await serve();
    const repoPath = makeRepo(root, "web");
    const added = await registry.add(repoPath);
    if (!added.ok) throw new Error(added.error);
    const worktree = await createThreadWorktree({ repo: added.repo, ownerName: "Maus", threadId: "thread-1", dataDir: join(root, "data") });
    registry.recordWorktree({ ...worktree, threadId: "thread-1", repoName: "web", repoPath, owner: { kind: "bot", id: "b1", name: "Maus" }, title: "Fix" });

    const status = await (await send("GET", "/api/repos/worktrees/thread-1")).json();
    expect(status).toMatchObject({ worktree: { branch: "atomic/maus/thread1" }, status: { clean: true }, github: { available: true, authenticated: true } });

    for (const body of [{}, { confirm: "true" }, { confirm: 1 }]) {
      const refused = await send("POST", "/api/repos/worktrees/thread-1/pull-request", body);
      expect(refused.status).toBe(400);
    }
    expect(commands).toEqual([]);

    const opened = await send("POST", "/api/repos/worktrees/thread-1/pull-request", { confirm: true, title: "Fix" });
    expect(await opened.json()).toEqual({ url: "https://github.com/a/b/pull/1" });
    expect(commands.filter((command) => command.startsWith("git push"))).toEqual(["git push --set-upstream origin atomic/maus/thread1"]);

    expect((await send("POST", "/api/repos/worktrees/thread-1/remove")).status).toBe(200);
    expect(registry.listWorktrees()).toEqual([]);
    expect((await send("GET", "/api/repos/worktrees/thread-1")).status).toBe(404);
  });
});
