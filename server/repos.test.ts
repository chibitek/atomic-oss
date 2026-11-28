// The linked-repos registry against real git repositories in a temp folder:
// a non-git path is refused, remote and default branch are read (with any
// credentials stripped), discovery lists only repos one level down, and
// nothing in the registry flow changes a repository.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { RepoRegistry, redactRemoteUrl } from "./repos.ts";
import { gitIn, makeRepo } from "./testing/git-repo.ts";

/** Everything under .git that a write would touch, to prove reads stay reads. */
function gitSnapshot(dir: string): string {
  return [gitIn(dir, "for-each-ref"), gitIn(dir, "worktree", "list", "--porcelain"), readFileSync(join(dir, ".git", "config"), "utf8"),
    String(statSync(join(dir, ".git", "index")).mtimeMs)].join("\n");
}

let root: string;
let file: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "repos-registry-")));
  file = join(root, "repos.json");
});

describe("RepoRegistry", () => {
  it("adds a git repository with its remote and default branch", async () => {
    const repo = makeRepo(root, "api", { remote: "https://github.com/chibitek/api.git", originHead: "trunk", branch: "work" });
    const before = gitSnapshot(repo);
    const registry = new RepoRegistry(file);
    const added = await registry.add(repo);
    expect(added).toMatchObject({ ok: true, repo: { name: "api", path: repo, remoteUrl: "https://github.com/chibitek/api.git", defaultBranch: "trunk" } });
    expect(gitSnapshot(repo)).toBe(before);
    // persisted, owner-only
    expect(new RepoRegistry(file).list()).toEqual(registry.list());
    if (process.platform !== "win32") expect(statSync(file).mode & 0o077).toBe(0);
  });

  it("falls back to the checked-out branch without origin/HEAD, and to no remote", async () => {
    const repo = makeRepo(root, "local-only", { branch: "develop" });
    const added = await new RepoRegistry(file).add(repo);
    expect(added).toMatchObject({ ok: true, repo: { remoteUrl: null, defaultBranch: "develop" } });
  });

  it("refuses a folder that is not a git repository, a relative path and a missing folder", async () => {
    const plain = join(root, "plain");
    mkdirSync(plain);
    const registry = new RepoRegistry(file);
    expect(await registry.add(plain)).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("not a git repository") });
    expect(await registry.add("relative/path")).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("absolute") });
    expect(await registry.add(join(root, "missing"))).toMatchObject({ ok: false, status: 400, error: expect.stringContaining("doesn't exist") });
    expect(registry.list()).toEqual([]);
    expect(existsSync(join(plain, ".git"))).toBe(false);
  });

  it("registers a subfolder as its repository's top level, once", async () => {
    const repo = makeRepo(root, "web");
    mkdirSync(join(repo, "src"));
    const registry = new RepoRegistry(file);
    expect(await registry.add(join(repo, "src"))).toMatchObject({ ok: true, repo: { path: repo } });
    expect(await registry.add(repo)).toMatchObject({ ok: false, status: 409 });
  });

  it("never stores credentials from a remote URL", async () => {
    const repo = makeRepo(root, "secret", { remote: "https://someone:ghp_token123@github.com/chibitek/secret.git" });
    const added = await new RepoRegistry(file).add(repo);
    expect(added.ok && added.repo.remoteUrl).toBe("https://github.com/chibitek/secret.git");
    expect(readFileSync(file, "utf8")).not.toContain("ghp_token123");
    expect(redactRemoteUrl("git@github.com:chibitek/api.git")).toBe("git@github.com:chibitek/api.git");
  });

  it("refreshes remote and branch, and removes without touching the folder", async () => {
    const repo = makeRepo(root, "svc", { remote: "https://github.com/a/old.git" });
    const registry = new RepoRegistry(file);
    const added = await registry.add(repo);
    if (!added.ok) throw new Error(added.error);
    gitIn(repo, "remote", "set-url", "origin", "https://github.com/a/new.git");
    expect(await registry.refresh(added.repo.id)).toMatchObject({ ok: true, repo: { remoteUrl: "https://github.com/a/new.git" } });
    expect(registry.remove(added.repo.id)).toBe(true);
    expect(registry.list()).toEqual([]);
    expect(existsSync(join(repo, ".git"))).toBe(true);
    expect(await registry.refresh(added.repo.id)).toMatchObject({ ok: false, status: 404 });
  });

  it("discovers git repositories one level under a folder without adding or changing them", async () => {
    const parent = join(root, "repos");
    const one = makeRepo(parent, "one");
    const two = makeRepo(parent, "two", { remote: "git@github.com:a/two.git" });
    mkdirSync(join(parent, "not-a-repo"));
    makeRepo(join(parent, "nested"), "deeper");
    makeRepo(parent, ".hidden");
    const registry = new RepoRegistry(file);
    const added = await registry.add(one);
    const before = gitSnapshot(two);
    const found = await registry.discover(parent);
    expect(found.ok && found.repos.map((repo) => repo.name)).toEqual(["one", "two"]);
    expect(found.ok && found.repos[0]).toMatchObject({ path: one, repoId: added.ok ? added.repo.id : "" });
    expect(found.ok && found.repos[1]).toMatchObject({ path: two, remoteUrl: "git@github.com:a/two.git" });
    expect(found.ok && found.repos[1]).not.toHaveProperty("repoId");
    expect(registry.list()).toHaveLength(1);
    expect(gitSnapshot(two)).toBe(before);
    expect(await registry.discover(join(root, "nope"))).toMatchObject({ ok: false, status: 400 });
  });
});
