// GitHub repos for the conversation's repo picker: the list marks repos
// already cloned, a clone registers and links when it finishes, a folder
// already there is reused without cloning, and bad names or a signed-out
// CLI never run a clone.
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { GitHubRepos, type CloneJob } from "./repo-github.ts";
import type { CommandRunner } from "./repo-worktrees.ts";
import { RepoRegistry } from "./repos.ts";
import { makeRepo } from "./testing/git-repo.ts";

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "repo-github-"))); });

const LISTING = JSON.stringify([
  { full_name: "chibitek/atomic", description: "The app", private: true, pushed_at: "2026-11-18T00:00:00Z" },
  { full_name: "chibitek/mochii", description: null, private: true, pushed_at: null },
  { full_name: "../evil", description: "bad", private: false },
]);

function fakeGh(options: { signedIn?: boolean; cloneFails?: boolean } = {}) {
  const calls: string[] = [];
  const run: CommandRunner = async (command, args) => {
    calls.push(`${command} ${args.join(" ")}`);
    if (command !== "gh") return { code: 1, stdout: "", stderr: "unexpected" };
    if (args[0] === "--version") return { code: 0, stdout: "gh version 2.0\n", stderr: "" };
    if (args[0] === "auth") return { code: options.signedIn === false ? 1 : 0, stdout: "", stderr: "" };
    if (args[0] === "api") return { code: 0, stdout: LISTING, stderr: "" };
    if (args[0] === "repo" && args[1] === "clone") {
      if (options.cloneFails) return { code: 128, stdout: "", stderr: "fatal: repository not found\n" };
      const target = args[3]!;
      makeRepo(join(target, ".."), target.split("/").pop()!, { remote: `https://github.com/${args[2]}.git` });
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 1, stdout: "", stderr: "unknown" };
  };
  return { run, calls };
}

async function settled(github: GitHubRepos, name: string): Promise<CloneJob> {
  for (let i = 0; i < 50; i += 1) {
    const job = github.clones().find((candidate) => candidate.nameWithOwner === name);
    if (job && job.state !== "cloning") return job;
    await new Promise((done) => setTimeout(done, 20));
  }
  throw new Error("clone never settled");
}

describe("GitHubRepos", () => {
  it("lists the account's repos and marks the ones already in your repos", async () => {
    const registry = new RepoRegistry(join(root, "repos.json"));
    const folder = join(root, "repos");
    const existing = makeRepo(folder, "mochii");
    await registry.add(existing);
    const github = new GitHubRepos(registry, fakeGh().run, folder);
    const listed = await github.list();
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.repos.map((repo) => repo.nameWithOwner)).toEqual(["chibitek/atomic", "chibitek/mochii"]);
    expect(listed.repos[1]!.repoId).toBe(registry.list()[0]!.id);
    expect(listed.repos[0]!.repoId).toBeUndefined();
  });

  it("clones into the clone folder, registers the repo and links it to the thread", async () => {
    const registry = new RepoRegistry(join(root, "repos.json"));
    const gh = fakeGh();
    const github = new GitHubRepos(registry, gh.run, join(root, "repos"));
    const links: Array<[string, string]> = [];
    const started = await github.clone("chibitek/atomic", "thread-1", (threadId, repoId) => { links.push([threadId, repoId]); return { ok: true }; });
    expect(started).toMatchObject({ ok: true, job: { state: "cloning", threadId: "thread-1" } });
    const job = await settled(github, "chibitek/atomic");
    expect(job.state).toBe("done");
    expect(gh.calls).toContain(`gh repo clone chibitek/atomic ${join(root, "repos", "atomic")}`);
    const repo = registry.list()[0]!;
    expect(repo.path).toBe(join(root, "repos", "atomic"));
    expect(repo.remoteUrl).toBe("https://github.com/chibitek/atomic.git");
    expect(links).toEqual([["thread-1", repo.id]]);
    expect(job.repoId).toBe(repo.id);
  });

  it("reuses a folder that is already there instead of cloning again", async () => {
    const registry = new RepoRegistry(join(root, "repos.json"));
    const folder = join(root, "repos");
    makeRepo(folder, "atomic");
    const gh = fakeGh();
    const github = new GitHubRepos(registry, gh.run, folder);
    const started = await github.clone("chibitek/atomic", undefined, () => ({ ok: true }));
    expect(started).toMatchObject({ ok: true, job: { state: "done" } });
    expect(registry.list()).toHaveLength(1);
    expect(gh.calls.some((call) => call.includes("repo clone"))).toBe(false);
  });

  it("reports a failed clone and refuses bad names and a signed-out CLI without cloning", async () => {
    const registry = new RepoRegistry(join(root, "repos.json"));
    const failing = fakeGh({ cloneFails: true });
    const github = new GitHubRepos(registry, failing.run, join(root, "repos"));
    await github.clone("chibitek/nope", undefined, () => ({ ok: true }));
    expect(await settled(github, "chibitek/nope")).toMatchObject({ state: "failed", error: "Clone failed: fatal: repository not found" });
    expect(registry.list()).toHaveLength(0);

    expect(await github.clone("../evil", undefined, () => ({ ok: true }))).toMatchObject({ ok: false, status: 400 });
    expect(await github.clone("owner/name/extra", undefined, () => ({ ok: true }))).toMatchObject({ ok: false, status: 400 });

    const signedOut = fakeGh({ signedIn: false });
    const offline = new GitHubRepos(registry, signedOut.run, join(root, "repos"));
    expect(await offline.clone("chibitek/atomic", undefined, () => ({ ok: true }))).toMatchObject({ ok: false, status: 409 });
    expect(await offline.list()).toMatchObject({ ok: false, status: 409 });
    expect(signedOut.calls.some((call) => call.includes("repo clone"))).toBe(false);
    expect(offline.clones()).toEqual([]);
  });
});
