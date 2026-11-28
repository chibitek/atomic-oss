// Thread worktrees in a temp repository: created outside the repo on the
// thread's own branch, removed only when clean, and a pull request that
// pushes only through the confirmed path (with a fake runner, never a real
// remote).
import { existsSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import {
  createThreadWorktree, openPullRequest, removeThreadWorktree, shortThreadId, worktreeBranchName, worktreeStatus,
  type CommandRunner,
} from "./repo-worktrees.ts";
import type { Repo } from "../shared/repos.ts";
import { gitIn, makeRepo } from "./testing/git-repo.ts";

let root: string;
let repo: Repo;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "repo-worktrees-")));
  const path = makeRepo(root, "api");
  repo = { id: "r1", name: "api", path, remoteUrl: null, defaultBranch: "main", addedAt: 1 };
});

describe("thread worktrees", () => {
  it("names the branch after the bot or room and the thread", () => {
    expect(worktreeBranchName("Code Maus!", "3f2a9c1e-7b44-4c1a-9e0d-000000000000")).toBe("atomic/code-maus/3f2a9c1e");
    expect(worktreeBranchName("中文", "x")).toBe("atomic/bot/x");
    expect(shortThreadId("--")).toBe("thread");
  });

  it("creates the worktree outside the repository from the default branch", async () => {
    const dataDir = join(root, "data");
    const worktree = await createThreadWorktree({ repo, ownerName: "Maus", threadId: "abcdef123456", dataDir });
    expect(worktree).toMatchObject({ repoId: "r1", branch: "atomic/maus/abcdef12", baseBranch: "main", path: join(dataDir, "worktrees", "api", "abcdef12") });
    expect(existsSync(join(worktree.path, "README.md"))).toBe(true);
    expect(gitIn(worktree.path, "symbolic-ref", "--short", "HEAD")).toBe("atomic/maus/abcdef12");
    expect(worktree.path.startsWith(repo.path)).toBe(false);
    // the person's checkout is untouched: same branch, no untracked folder
    expect(gitIn(repo.path, "symbolic-ref", "--short", "HEAD")).toBe("main");
    expect(gitIn(repo.path, "status", "--porcelain")).toBe("");
    // a retry adopts the same worktree instead of failing
    const again = await createThreadWorktree({ repo, ownerName: "Maus", threadId: "abcdef123456", dataDir });
    expect(again.path).toBe(worktree.path);
  });

  it("refuses to remove a worktree with uncommitted work, then removes it once clean", async () => {
    const worktree = await createThreadWorktree({ repo, ownerName: "Maus", threadId: "t1", dataDir: join(root, "data") });
    const entry = { ...worktree, repoPath: repo.path };
    writeFileSync(join(worktree.path, "draft.txt"), "unsaved idea\n");
    expect(await worktreeStatus(entry)).toMatchObject({ exists: true, clean: false, changes: ["?? draft.txt"] });
    const refused = await removeThreadWorktree(entry);
    expect(refused).toMatchObject({ ok: false, status: 409, error: expect.stringContaining("uncommitted") });
    expect(existsSync(join(worktree.path, "draft.txt"))).toBe(true);

    gitIn(worktree.path, "add", "draft.txt");
    gitIn(worktree.path, "-c", "user.email=t@example.com", "-c", "user.name=T", "commit", "-q", "-m", "draft");
    expect(await worktreeStatus(entry)).toMatchObject({ clean: true, ahead: 1 });
    expect(await removeThreadWorktree(entry)).toEqual({ ok: true });
    expect(existsSync(worktree.path)).toBe(false);
    // the branch and its commit are kept
    expect(gitIn(repo.path, "rev-list", "--count", "main..atomic/maus/t1")).toBe("1");
  });

  it("pushes and opens a pull request through gh, and explains a missing or signed-out gh", async () => {
    const worktree = await createThreadWorktree({ repo, ownerName: "Maus", threadId: "t2", dataDir: join(root, "data") });
    const calls: string[] = [];
    const runner = (gh: "missing" | "signed-out" | "ready"): CommandRunner => async (command, args) => {
      calls.push(`${command} ${args.join(" ")}`);
      if (command === "gh" && args[0] === "--version") return { code: gh === "missing" ? 127 : 0, stdout: "", stderr: "" };
      if (command === "gh" && args[0] === "auth") return { code: gh === "signed-out" ? 1 : 0, stdout: "", stderr: "" };
      if (command === "gh") return { code: 0, stdout: "https://github.com/chibitek/api/pull/7\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    };
    expect(await openPullRequest(worktree, {}, runner("missing"))).toMatchObject({ ok: false, error: expect.stringContaining("not installed") });
    expect(await openPullRequest(worktree, {}, runner("signed-out"))).toMatchObject({ ok: false, error: expect.stringContaining("gh auth login") });
    expect(calls.some((call) => call.startsWith("git push"))).toBe(false);
    const opened = await openPullRequest(worktree, { title: "Fix login", body: "Details" }, runner("ready"));
    expect(opened).toEqual({ ok: true, url: "https://github.com/chibitek/api/pull/7" });
    expect(calls).toContain("git push --set-upstream origin atomic/maus/t2");
    expect(calls).toContain("gh pr create --head atomic/maus/t2 --base main --title Fix login --body Details");
    expect(calls.some((call) => /merge/.test(call))).toBe(false);
  });
});
