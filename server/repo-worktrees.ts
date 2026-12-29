// "Work in its own worktree": a thread that opts in gets a git worktree of
// its primary repo on a branch of its own, so parallel threads never edit the
// same checkout.
//
//   branch  atomic/<bot-or-group-slug>/<short-thread-id>
//   folder  <data folder>/worktrees/<repo-name>/<short-thread-id>
//
// The folder lives in the app's data folder, outside the repository, so the
// repo's own tree never gains an untracked directory and deleting the app's
// data never touches the person's checkout. Creating a worktree adds the
// branch and git's worktree bookkeeping to the repository; nothing else here
// writes to a repo without the person's click:
//
// - Remove worktree runs `git worktree remove` without --force, and only
//   after `git status` shows no uncommitted or untracked files, so work is
//   never discarded silently. The branch is kept.
// - Open pull request pushes the branch and runs `gh pr create`, and only
//   when the request carries an explicit confirmation from the person. There
//   is no automatic push and no merge anywhere.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

import { git, gitEnv } from "./repos.ts";
import type { Repo, ThreadWorktree, WorktreeEntry } from "../shared/repos.ts";
import { execFileCommand } from "./procs.ts";

export const WORKTREES_DIRNAME = "worktrees";

export type RunResult = { code: number; stdout: string; stderr: string };
/** Runs a program without a shell. Injectable so tests never push anywhere. */
export type CommandRunner = (command: string, args: string[], options: { cwd: string; timeout?: number }) => Promise<RunResult>;

export const runCommand: CommandRunner = (command, args, options) => new Promise((done) => {
  execFileCommand(command, args, { cwd: options.cwd, env: gitEnv(), timeout: options.timeout ?? 120_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
    (error, stdout, stderr) => {
      const code = error ? (typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number" ? Number((error as { code?: unknown }).code) : 1) : 0;
      done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? (error ? error.message : "")) });
    });
});

/** Lowercase letters, digits and single hyphens; never empty. */
export function slug(value: string, fallback = "thread"): string {
  const cleaned = value.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "");
  return cleaned || fallback;
}

export function shortThreadId(threadId: string): string {
  return threadId.replace(/[^A-Za-z0-9]/g, "").slice(0, 8).toLowerCase() || "thread";
}

export function worktreeBranchName(ownerName: string, threadId: string): string {
  return `atomic/${slug(ownerName, "bot")}/${shortThreadId(threadId)}`;
}

export function worktreeFolder(dataDir: string, repoName: string, threadId: string): string {
  return join(dataDir, WORKTREES_DIRNAME, slug(repoName, "repo"), shortThreadId(threadId));
}

function lastLine(text: string): string {
  return text.trim().split("\n").filter(Boolean).slice(-2).join(" ").slice(0, 400);
}

/** The branch a new worktree starts from: the local default branch when it
 * exists, else the remote one, else whatever is checked out. */
async function startPoint(repo: Repo): Promise<{ ref: string; base: string }> {
  const branch = repo.defaultBranch;
  if (branch) {
    if ((await git(repo.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok) return { ref: branch, base: branch };
    if ((await git(repo.path, ["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`])).ok) return { ref: `origin/${branch}`, base: branch };
  }
  const head = await git(repo.path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return { ref: "HEAD", base: head.ok && head.stdout ? head.stdout : branch ?? "main" };
}

/** Create the thread's worktree. Throws with a message the chat can show. */
export async function createThreadWorktree(input: {
  repo: Repo;
  ownerName: string;
  threadId: string;
  dataDir: string;
}): Promise<ThreadWorktree> {
  const { repo, threadId } = input;
  const path = worktreeFolder(input.dataDir, repo.name, threadId);
  const branch = worktreeBranchName(input.ownerName, threadId);
  if (existsSync(path)) {
    // A retry after a crash between `worktree add` and saving the record:
    // adopt the folder only when it is that exact branch's worktree.
    const current = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
    if (current.ok && current.stdout === branch) {
      const { base } = await startPoint(repo);
      return { repoId: repo.id, path, branch, baseBranch: base, createdAt: Date.now() };
    }
    throw new Error(`Could not create the worktree: ${path} already exists`);
  }
  const { ref, base } = await startPoint(repo);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const branchExists = (await git(repo.path, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`])).ok;
  const added = await git(repo.path, branchExists ? ["worktree", "add", path, branch] : ["worktree", "add", "-b", branch, path, ref], 60_000);
  if (!added.ok) throw new Error(`Could not create the worktree for ${repo.name}: ${added.error}`);
  return { repoId: repo.id, path, branch, baseBranch: base, createdAt: Date.now() };
}

export interface WorktreeStatus {
  exists: boolean;
  /** No uncommitted or untracked files. */
  clean: boolean;
  /** `git status --porcelain` lines, at most 20. */
  changes: string[];
  /** Commits on the branch that the base branch does not have, when known. */
  ahead: number | null;
}

export async function worktreeStatus(entry: Pick<ThreadWorktree, "path" | "baseBranch">): Promise<WorktreeStatus> {
  if (!existsSync(entry.path)) return { exists: false, clean: true, changes: [], ahead: null };
  const status = await git(entry.path, ["status", "--porcelain", "--untracked-files=all"]);
  if (!status.ok) return { exists: true, clean: false, changes: [status.error], ahead: null };
  const changes = status.stdout ? status.stdout.split("\n").filter(Boolean) : [];
  let ahead: number | null = null;
  for (const base of [entry.baseBranch, `origin/${entry.baseBranch}`]) {
    const count = await git(entry.path, ["rev-list", "--count", `${base}..HEAD`]);
    if (count.ok && /^\d+$/.test(count.stdout)) { ahead = Number(count.stdout); break; }
  }
  return { exists: true, clean: changes.length === 0, changes: changes.slice(0, 20), ahead };
}

/** Remove a clean worktree. Refuses (409) while anything is uncommitted. */
export async function removeThreadWorktree(entry: Pick<WorktreeEntry, "path" | "repoPath" | "baseBranch">): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const status = await worktreeStatus(entry);
  if (!status.exists) {
    // The folder is already gone; let git drop its bookkeeping for it.
    await git(entry.repoPath, ["worktree", "prune"]);
    return { ok: true };
  }
  if (!status.clean) {
    return { ok: false, status: 409, error: `The worktree has ${status.changes.length === 20 ? "20 or more" : status.changes.length} uncommitted change${status.changes.length === 1 ? "" : "s"}. Commit or discard them in ${entry.path} first; Atomic never deletes uncommitted work.` };
  }
  const removed = await git(entry.repoPath, ["worktree", "remove", entry.path], 60_000);
  if (!removed.ok) return { ok: false, status: 409, error: `Could not remove the worktree: ${removed.error}` };
  return { ok: true };
}

/** Whether the GitHub CLI is installed and signed in. */
export async function githubCliStatus(run: CommandRunner = runCommand, cwd = process.cwd()): Promise<{ available: boolean; authenticated: boolean }> {
  const version = await run("gh", ["--version"], { cwd, timeout: 10_000 });
  if (version.code !== 0) return { available: false, authenticated: false };
  const auth = await run("gh", ["auth", "status"], { cwd, timeout: 15_000 });
  return { available: true, authenticated: auth.code === 0 };
}

/** Push the thread's branch and open a pull request against its base. The
 * caller has already checked the person's explicit confirmation. */
export async function openPullRequest(
  entry: Pick<WorktreeEntry, "path" | "branch" | "baseBranch">,
  details: { title?: string; body?: string },
  run: CommandRunner = runCommand,
): Promise<{ ok: true; url: string } | { ok: false; status: number; error: string }> {
  if (!existsSync(entry.path)) return { ok: false, status: 409, error: "The worktree folder no longer exists." };
  const gh = await githubCliStatus(run, entry.path);
  if (!gh.available) return { ok: false, status: 409, error: "The GitHub CLI (gh) is not installed on this computer." };
  if (!gh.authenticated) return { ok: false, status: 409, error: "The GitHub CLI is not signed in. Run gh auth login in a terminal, then try again." };
  const push = await run("git", ["push", "--set-upstream", "origin", entry.branch], { cwd: entry.path, timeout: 120_000 });
  if (push.code !== 0) return { ok: false, status: 502, error: `Could not push ${entry.branch}: ${lastLine(push.stderr || push.stdout)}` };
  const title = details.title?.trim();
  const args = ["pr", "create", "--head", entry.branch, "--base", entry.baseBranch,
    ...(title ? ["--title", title, "--body", details.body?.trim() || ""] : ["--fill"])];
  const created = await run("gh", args, { cwd: entry.path, timeout: 120_000 });
  if (created.code !== 0) return { ok: false, status: 502, error: `Could not open the pull request: ${lastLine(created.stderr || created.stdout)}` };
  const url = created.stdout.trim().split("\n").reverse().find((line) => /^https?:\/\//.test(line.trim()))?.trim() ?? created.stdout.trim();
  return { ok: true, url };
}

/** Idle provider processes must let go of a worktree before removal on Windows. */
export async function removeReleasedThreadWorktree(entry: WorktreeEntry, adapters: ReadonlyArray<Pick<import("./contracts.ts").ProviderAdapter, "releaseThread">>) {
  await Promise.all(adapters.map((adapter) => adapter.releaseThread?.(entry.threadId).catch(() => undefined)));
  return removeThreadWorktree(entry);
}
