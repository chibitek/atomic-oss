// PAW version history: commit the approved organization and department
// layers to the organization's private GitHub repo, so any file can be
// compared with or restored to an earlier version.
//
//   pnpm paw:history --approver "Erick Grau" --task <Mochii task URL or id> --message "Approve voice change"
//
// Options:
//   --source <folder>   the approved copy to record (default: paw.yaml's
//                       sync.localSource, else ~/workspace/PAW-seed/chibitek)
//   --repo <owner/name> default: paw.yaml's sync.history.repo, else chibitek/paw-chibitek
//   --checkout <folder> where the repo is cloned (default ~/.atomic-app/paw/history/<owner>-<name>)
//   --dry-run           show what would change; commit and push nothing
//
// The repo must already exist and be private: creating it is the
// organization owner's one-time step (docs/chibitek/paw-v1.md). This script
// never creates repos, never force-pushes and never commits to a branch other
// than the repo's default branch. Files that look like they hold a password
// or key are refused.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

export const DEFAULT_REPO = "chibitek/paw-chibitek";
const SECRET = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abpr]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|postgres(?:ql)?:\/\/[^\s:]+:[^\s@]+@)/;

export function parseArgs(argv) {
  const out = { dryRun: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg.startsWith("--")) out[arg.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = argv[++index];
  }
  return out;
}

const expand = (path) => (path.startsWith("~/") || path.startsWith("~\\") ? resolve(homedir(), path.slice(2)) : resolve(path));

function files(root, under = "") {
  const start = join(root, under);
  if (!existsSync(start)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile()) out.push(relative(root, path).split(sep).join("/"));
    }
  };
  walk(start);
  return out.sort();
}

/** The files that go into history: paw.yaml, org/ and departments/. */
export function historyFiles(source) {
  return [...(existsSync(join(source, "paw.yaml")) ? ["paw.yaml"] : []), ...files(source, "org"), ...files(source, "departments")];
}

export function secretFiles(source, list) {
  return list.filter((path) => SECRET.test(readFileSync(join(source, ...path.split("/")), "utf8")));
}

export function commitMessage({ message, approver, task }) {
  return [
    message || "Approved PAW change",
    "",
    `Approved-by: ${approver || "unknown"}`,
    ...(task ? [`Mochii-task: ${/^https?:/.test(task) ? task : `https://mochii.example.invalid/tasks?task=${task}`}`] : []),
  ].join("\n");
}

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let manifest = {};
  const guess = expand(args.source ?? "~/workspace/PAW-seed/chibitek");
  try {
    manifest = parse(readFileSync(join(guess, "paw.yaml"), "utf8")) ?? {};
  } catch {
    // no manifest: defaults
  }
  const source = expand(args.source ?? manifest?.sync?.localSource ?? "~/workspace/PAW-seed/chibitek");
  const repo = args.repo ?? manifest?.sync?.history?.repo ?? DEFAULT_REPO;
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`not a GitHub repo name: ${repo}`);
  if (!existsSync(source) || !statSync(source).isDirectory()) throw new Error(`no approved copy at ${source}`);
  const list = historyFiles(source);
  if (!list.length) throw new Error(`nothing to record in ${source}`);
  const secrets = secretFiles(source, list);
  if (secrets.length) throw new Error(`refusing: these files look like they hold a password or key: ${secrets.join(", ")}`);

  const checkout = expand(args.checkout ?? join(homedir(), ".atomic-app", "paw", "history", repo.replace("/", "-")));
  if (!existsSync(join(checkout, ".git"))) {
    mkdirSync(checkout, { recursive: true });
    execFileSync("gh", ["repo", "clone", repo, checkout], { stdio: "inherit" });
  } else {
    git(checkout, ["pull", "--ff-only"]);
  }
  for (const folder of ["org", "departments"]) rmSync(join(checkout, folder), { recursive: true, force: true });
  for (const path of list) {
    const to = join(checkout, ...path.split("/"));
    mkdirSync(join(to, ".."), { recursive: true });
    cpSync(join(source, ...path.split("/")), to);
  }
  git(checkout, ["add", "-A"]);
  const changed = git(checkout, ["status", "--porcelain"]);
  if (!changed) {
    console.log("No changes to record.");
    return;
  }
  console.log(changed);
  if (args.dryRun) {
    console.log("Dry run: nothing committed.");
    git(checkout, ["reset", "--hard", "HEAD"]);
    return;
  }
  git(checkout, ["commit", "-m", commitMessage(args)]);
  git(checkout, ["push"]);
  console.log(`Recorded in ${repo}: ${git(checkout, ["rev-parse", "--short", "HEAD"])}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
