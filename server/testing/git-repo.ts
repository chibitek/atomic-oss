// Real git repositories for tests: a temp folder, one commit, optional
// origin remote and origin/HEAD. Never touches the person's own repos.
import { execFileSync } from "node:child_process";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" } }).trim();
}

/** A repository with one commit on `branch`, an origin remote and origin/HEAD. */
export function makeRepo(parent: string, name: string, options: { branch?: string; remote?: string; originHead?: string } = {}): string {
  const dir = join(parent, name);
  mkdirSync(dir, { recursive: true });
  gitIn(dir, "init", "-q", "-b", options.branch ?? "main");
  gitIn(dir, "config", "user.email", "test@example.com");
  gitIn(dir, "config", "user.name", "Test");
  gitIn(dir, "config", "commit.gpgsign", "false");
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  gitIn(dir, "add", "README.md");
  gitIn(dir, "commit", "-q", "-m", "init");
  if (options.remote) gitIn(dir, "remote", "add", "origin", options.remote);
  if (options.originHead) gitIn(dir, "symbolic-ref", "refs/remotes/origin/HEAD", `refs/remotes/origin/${options.originHead}`);
  // .native: on Windows it also expands 8.3 short names (RUNNER~1), as git does.
  return realpathSync.native(dir);
}

