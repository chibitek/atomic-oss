// The linked-repos registry (Settings > Repos): git repositories on this
// computer that bots, group chats and threads can link to.
//
// Everything here only READS a repository: `rev-parse`, `remote get-url`,
// `symbolic-ref`. Adding, refreshing, discovering and removing never runs a
// git command that changes a repo; removing a repo drops it from the list
// and leaves the folder alone. Worktrees, which do change a repo, live in
// server/repo-worktrees.ts and run only when a thread opts in.
//
// The registry is owner-only JSON in the app's data folder, next to
// bots.json. A remote URL is stored with any credentials stripped, so a
// token pasted into an https remote never reaches a client or a prompt.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { newId } from "./contracts.ts";
import type { Repo, WorktreeEntry } from "../shared/repos.ts";
import { execFileCommand } from "./procs.ts";

const GIT_TIMEOUT_MS = 10_000;
const DISCOVER_LIMIT = 200;

/** Git environment for read-only calls: no prompts, and none of the
 * variables that would point git at a different repository than the path. */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CEILING_DIRECTORIES", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  return env;
}

export type GitResult = { ok: true; stdout: string } | { ok: false; error: string };

/** `git -C <cwd> <args>`, trimmed stdout. Never throws. */
export function git(cwd: string, args: string[], timeout = GIT_TIMEOUT_MS): Promise<GitResult> {
  return new Promise((done) => {
    execFileCommand("git", ["-C", cwd, ...args], { env: gitEnv(), timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        const message = String(stderr || error.message).trim().split("\n").filter(Boolean).slice(-2).join(" ");
        done({ ok: false, error: message || "git failed" });
      } else done({ ok: true, stdout: String(stdout).trim() });
    });
  });
}

/** Remove `user:password@` from a remote URL. SSH shorthand (git@host:path)
 * has no password and is returned as is. */
export function redactRemoteUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      parsed.username = "";
      parsed.password = "";
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

function expandHome(input: string): string {
  return input === "~" || input.startsWith("~/") ? homedir() + input.slice(1) : input;
}

/** What `git` says about a folder: its top level, origin and default branch. */
export async function readRepoFacts(path: string): Promise<{ ok: true; path: string; remoteUrl: string | null; defaultBranch: string | null } | { ok: false; error: string }> {
  const top = await git(path, ["rev-parse", "--show-toplevel"]);
  if (!top.ok || !top.stdout) return { ok: false, error: `that folder is not a git repository: ${path}` };
  let root = resolve(top.stdout);
  try { root = realpathSync(root); } catch {}
  const [remote, originHead, head] = await Promise.all([
    git(root, ["remote", "get-url", "origin"]),
    git(root, ["symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]),
    git(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  const defaultBranch = originHead.ok && originHead.stdout
    ? originHead.stdout.replace(/^origin\//, "")
    : head.ok && head.stdout ? head.stdout : null;
  return {
    ok: true,
    path: root,
    remoteUrl: remote.ok && remote.stdout ? redactRemoteUrl(remote.stdout) : null,
    defaultBranch,
  };
}

/** Validate a path the person typed or picked: absolute, existing folder. */
export function checkedFolder(input: unknown): { ok: true; path: string } | { ok: false; error: string } {
  if (typeof input !== "string" || !input.trim()) return { ok: false, error: "path must be an absolute folder path" };
  const expanded = expandHome(input.trim());
  if (!isAbsolute(expanded)) return { ok: false, error: "path must be an absolute folder path" };
  const path = resolve(expanded);
  let stat;
  try { stat = statSync(path); } catch { return { ok: false, error: `that folder doesn't exist: ${path}` }; }
  if (!stat.isDirectory()) return { ok: false, error: `that path is not a folder: ${path}` };
  return { ok: true, path };
}

export interface DiscoveredRepo {
  name: string;
  path: string;
  remoteUrl: string | null;
  defaultBranch: string | null;
  /** The id when this repo is already in the registry. */
  repoId?: string;
}

interface RegistryFile {
  version: 1;
  repos: Repo[];
  worktrees: WorktreeEntry[];
}

export class RepoRegistry {
  private repos: Repo[] = [];
  private worktrees: WorktreeEntry[] = [];
  private readonly file: string;
  private readonly onChange: () => void;

  constructor(file: string, onChange: () => void = () => {}) {
    this.file = file;
    this.onChange = onChange;
    this.load();
  }

  private load(): void {
    if (!existsSync(this.file)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.file, "utf8")) as Partial<RegistryFile>;
      this.repos = Array.isArray(parsed.repos) ? parsed.repos.filter((repo) => typeof repo?.id === "string" && typeof repo.path === "string") : [];
      this.worktrees = Array.isArray(parsed.worktrees) ? parsed.worktrees.filter((entry) => typeof entry?.threadId === "string" && typeof entry.path === "string") : [];
    } catch {
      this.repos = [];
      this.worktrees = [];
    }
  }

  private save(): void {
    const data: RegistryFile = { version: 1, repos: this.repos, worktrees: this.worktrees };
    writeFileAtomic(this.file, JSON.stringify(data, null, 2), { mode: 0o600 });
    this.onChange();
  }

  list(): Repo[] {
    return this.repos.map((repo) => ({ ...repo }));
  }

  get(id: string): Repo | undefined {
    const repo = this.repos.find((candidate) => candidate.id === id);
    return repo ? { ...repo } : undefined;
  }

  has(id: string): boolean {
    return this.repos.some((repo) => repo.id === id);
  }

  /** Register a repository by path. The path must be an existing git
   * repository; a subfolder registers its top level. */
  async add(input: unknown): Promise<{ ok: true; repo: Repo } | { ok: false; status: number; error: string }> {
    const ensured = await this.ensure(input);
    if (!ensured.ok) return ensured;
    if (!ensured.added) return { ok: false, status: 409, error: `${ensured.repo.name} is already in your repos` };
    return { ok: true, repo: ensured.repo };
  }

  /** The repo at `input`, registered now when it was not yet. */
  async ensure(input: unknown): Promise<{ ok: true; repo: Repo; added: boolean } | { ok: false; status: number; error: string }> {
    const folder = checkedFolder(input);
    if (!folder.ok) return { ok: false, status: 400, error: folder.error };
    const facts = await readRepoFacts(folder.path);
    if (!facts.ok) return { ok: false, status: 400, error: facts.error };
    const existing = this.repos.find((repo) => repo.path === facts.path);
    if (existing) return { ok: true, repo: { ...existing }, added: false };
    const now = Date.now();
    const repo: Repo = {
      id: newId(),
      name: basename(facts.path) || facts.path,
      path: facts.path,
      remoteUrl: facts.remoteUrl,
      defaultBranch: facts.defaultBranch,
      addedAt: now,
      refreshedAt: now,
    };
    this.repos.push(repo);
    this.save();
    return { ok: true, repo: { ...repo }, added: true };
  }


  /** Read remote and default branch again. A repo whose folder is gone
   * stays listed, with the reason, so links to it are not lost silently. */
  async refresh(id: string): Promise<{ ok: true; repo: Repo } | { ok: false; status: number; error: string }> {
    const repo = this.repos.find((candidate) => candidate.id === id);
    if (!repo) return { ok: false, status: 404, error: "no such repo" };
    const facts = await readRepoFacts(repo.path);
    if (!facts.ok) return { ok: false, status: 409, error: facts.error };
    repo.remoteUrl = facts.remoteUrl;
    repo.defaultBranch = facts.defaultBranch;
    repo.refreshedAt = Date.now();
    this.save();
    return { ok: true, repo: { ...repo } };
  }


  /** Forget a repo. The folder on disk is not touched. */
  remove(id: string): boolean {
    const before = this.repos.length;
    this.repos = this.repos.filter((repo) => repo.id !== id);
    if (this.repos.length === before) return false;
    this.save();
    return true;
  }

  /** Git repositories one level under `folder` (default ~/repos). Reads
   * only; nothing is added until the person chooses. */
  async discover(input?: unknown): Promise<{ ok: true; folder: string; repos: DiscoveredRepo[]; truncated: boolean } | { ok: false; status: number; error: string }> {
    const folder = checkedFolder(input === undefined || input === null || input === "" ? join(homedir(), "repos") : input);
    if (!folder.ok) return { ok: false, status: 400, error: folder.error };
    let names: string[];
    try {
      names = readdirSync(folder.path, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name)
        .sort((a, b) => a.localeCompare(b));
    } catch (error) {
      return { ok: false, status: 400, error: `could not read ${folder.path}: ${(error as Error).message}` };
    }
    const candidates = names.filter((name) => existsSync(join(folder.path, name, ".git")));
    const truncated = candidates.length > DISCOVER_LIMIT;
    const repos = await Promise.all(candidates.slice(0, DISCOVER_LIMIT).map(async (name): Promise<DiscoveredRepo | null> => {
      const facts = await readRepoFacts(join(folder.path, name));
      if (!facts.ok) return null;
      const known = this.repos.find((repo) => repo.path === facts.path);
      return { name, path: facts.path, remoteUrl: facts.remoteUrl, defaultBranch: facts.defaultBranch, ...(known ? { repoId: known.id } : {}) };
    }));
    return { ok: true, folder: folder.path, repos: repos.filter((repo): repo is DiscoveredRepo => repo !== null), truncated };
  }

  // ── worktrees Atomic created for threads ─────────────────────────────
  // Kept here, not only on the thread, so a worktree outlives a deleted
  // thread and can still be removed or turned into a pull request.
  listWorktrees(): WorktreeEntry[] {
    return this.worktrees.map((entry) => ({ ...entry, owner: { ...entry.owner } }));
  }

  worktree(threadId: string): WorktreeEntry | undefined {
    const entry = this.worktrees.find((candidate) => candidate.threadId === threadId);
    return entry ? { ...entry, owner: { ...entry.owner } } : undefined;
  }

  recordWorktree(entry: WorktreeEntry): void {
    this.worktrees = this.worktrees.filter((candidate) => candidate.threadId !== entry.threadId);
    this.worktrees.push({ ...entry, owner: { ...entry.owner } });
    this.save();
  }

  /** The worktree folder is gone (the branch is kept): forget it. */
  forgetWorktree(threadId: string): void {
    const before = this.worktrees.length;
    this.worktrees = this.worktrees.filter((candidate) => candidate.threadId !== threadId);
    if (this.worktrees.length !== before) this.save();
  }

  /** Keep the thread title current in the list after a rename. */
  retitleWorktree(threadId: string, title: string): void {
    const entry = this.worktrees.find((candidate) => candidate.threadId === threadId);
    if (!entry || entry.title === title) return;
    entry.title = title;
    this.save();
  }
}
