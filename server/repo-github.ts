// GitHub repositories the signed-in GitHub CLI can reach, and clones of
// them into the default clone folder (~/repos), so a conversation can link
// a repo that is not on this computer yet. Everything goes through `gh`
// without a shell; nothing here pushes. A clone runs in the background and
// the job is reported until it is done, because a phone's request times out
// long before a large clone finishes.
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { githubCliStatus, runCommand, type CommandRunner } from "./repo-worktrees.ts";
import type { RepoRegistry } from "./repos.ts";

export interface GitHubRepo {
  nameWithOwner: string;
  description: string | null;
  private: boolean;
  pushedAt: string | null;
  /** Already in your repos: the registry id of its clone. */
  repoId?: string;
}

export interface CloneJob {
  nameWithOwner: string;
  state: "cloning" | "done" | "failed";
  startedAt: number;
  threadId?: string;
  repoId?: string;
  error?: string;
}

export type CloneLink = (threadId: string, repoId: string) => { ok: true } | { ok: false; status: number; error: string };

/** owner/name as GitHub allows it; nothing that could leave the clone folder. */
export const GITHUB_REPO_NAME = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/;
const LIST_URL = "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,organization_member";
const JOB_TTL_MS = 60 * 60 * 1000;

export class GitHubRepos {
  private readonly jobs = new Map<string, CloneJob>();

  // Plain fields, not parameter properties: Node's type stripping (the dev
  // and verification server) refuses those.
  private readonly registry: RepoRegistry;
  private readonly run: CommandRunner;
  readonly folder: string;

  constructor(registry: RepoRegistry, run: CommandRunner = runCommand, folder: string = join(homedir(), "repos")) {
    this.registry = registry;
    this.run = run;
    this.folder = folder;
  }

  /** The newest hundred repos the account can push to or read as a member. */
  async list(): Promise<{ ok: true; repos: GitHubRepo[]; clones: CloneJob[] } | { ok: false; status: number; error: string }> {
    const cli = await this.cli();
    if (!cli.ok) return cli;
    const result = await this.run("gh", ["api", LIST_URL], { cwd: this.cwd(), timeout: 30_000 });
    if (result.code !== 0) return { ok: false, status: 502, error: `GitHub did not answer: ${result.stderr.trim().split("\n").pop() ?? "unknown error"}` };
    let rows: unknown;
    try { rows = JSON.parse(result.stdout); } catch { return { ok: false, status: 502, error: "GitHub sent something Atomic could not read" }; }
    if (!Array.isArray(rows)) return { ok: false, status: 502, error: "GitHub sent something Atomic could not read" };
    const byPath = new Map(this.registry.list().map((repo) => [repo.path, repo.id]));
    const repos = rows.flatMap((row): GitHubRepo[] => {
      const r = row as Record<string, unknown>;
      if (typeof r.full_name !== "string" || !GITHUB_REPO_NAME.test(r.full_name)) return [];
      const repoId = byPath.get(join(this.folder, basename(r.full_name)));
      return [{
        nameWithOwner: r.full_name,
        description: typeof r.description === "string" ? r.description : null,
        private: r.private === true,
        pushedAt: typeof r.pushed_at === "string" ? r.pushed_at : null,
        ...(repoId ? { repoId } : {}),
      }];
    });
    return { ok: true, repos, clones: this.clones() };
  }

  clones(): CloneJob[] {
    const cutoff = Date.now() - JOB_TTL_MS;
    for (const [key, job] of this.jobs) if (job.state !== "cloning" && job.startedAt < cutoff) this.jobs.delete(key);
    return [...this.jobs.values()].map((job) => ({ ...job }));
  }

  /** Clone into the clone folder (or reuse the folder already there),
   * register it and, with a thread, link it. Returns at once with the job;
   * `done` means the repo is registered and linked. */
  async clone(nameWithOwner: unknown, threadId: string | undefined, link: CloneLink): Promise<{ ok: true; job: CloneJob } | { ok: false; status: number; error: string }> {
    if (typeof nameWithOwner !== "string" || !GITHUB_REPO_NAME.test(nameWithOwner)) return { ok: false, status: 400, error: "nameWithOwner must look like owner/name" };
    const running = this.jobs.get(nameWithOwner);
    if (running?.state === "cloning") return { ok: true, job: { ...running } };
    const target = join(this.folder, basename(nameWithOwner));
    const job: CloneJob = { nameWithOwner, state: "cloning", startedAt: Date.now(), ...(threadId ? { threadId } : {}) };
    this.jobs.set(nameWithOwner, job);
    if (existsSync(target)) {
      await this.finish(job, target, link);
      return { ok: true, job: { ...job } };
    }
    const cli = await this.cli();
    if (!cli.ok) { this.jobs.delete(nameWithOwner); return cli; }
    void this.run("gh", ["repo", "clone", nameWithOwner, target], { cwd: this.cwd(), timeout: 10 * 60_000 }).then(async (result) => {
      if (result.code !== 0) {
        job.state = "failed";
        job.error = `Clone failed: ${result.stderr.trim().split("\n").pop() || "unknown error"}`;
        return;
      }
      await this.finish(job, target, link);
    });
    return { ok: true, job: { ...job } };
  }

  private async finish(job: CloneJob, target: string, link: CloneLink): Promise<void> {
    const ensured = await this.registry.ensure(target);
    if (!ensured.ok) { job.state = "failed"; job.error = ensured.error; return; }
    job.repoId = ensured.repo.id;
    if (job.threadId) {
      const linked = link(job.threadId, ensured.repo.id);
      if (!linked.ok) { job.state = "failed"; job.error = linked.error; return; }
    }
    job.state = "done";
  }

  private async cli(): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
    const gh = await githubCliStatus(this.run, this.cwd());
    if (!gh.available) return { ok: false, status: 409, error: "The GitHub CLI (gh) is not installed on this computer." };
    if (!gh.authenticated) return { ok: false, status: 409, error: "The GitHub CLI is not signed in. Run gh auth login in a terminal on this computer, then try again." };
    return { ok: true };
  }

  private cwd(): string {
    mkdirSync(this.folder, { recursive: true });
    return this.folder;
  }
}
