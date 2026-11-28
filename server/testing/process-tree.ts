// Find and end the processes a test left behind.
//
// A test server spawns its engine CLIs through spawnCli, which gives each one
// its own process group (procs.ts) so the server can reap a CLI's own
// children. The flip side: killing the server, or its group, does not reach
// those CLIs. When a server is SIGKILLed, or exits before its sessions close,
// a fake CLI is reparented to init and, in a mode that holds a keep-alive
// timer, runs forever. CI runners collected fake-acp-cli.ts processes days
// old that way.
//
// Three layers stop that:
//   - the fakes exit on stdin EOF and when their parent dies (fake-acp-cli.ts);
//   - waitForExit() (cleanup.ts) snapshots a child's descendants before it
//     kills the child, then ends any of them still alive afterwards;
//   - setup.ts reaps whatever a test file left under the worker, and fails the
//     file if anything survives SIGKILL.
// POSIX only: Windows tears trees down with taskkill /T (procs.ts).
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export interface ProcessInfo {
  pid: number;
  ppid: number;
  /** The full command line, arguments joined by spaces. */
  command: string;
}

/** The repo checkout these helpers belong to. */
export const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Every process this user can see, or [] where that cannot be read. */
export function listProcesses(): ProcessInfo[] {
  if (process.platform === "linux") {
    const out: ProcessInfo[] = [];
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/.test(entry)) continue;
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        // the command name sits in parentheses and may hold spaces
        const ppid = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
        const command = readFileSync(`/proc/${entry}/cmdline`, "utf8").split("\0").filter(Boolean).join(" ");
        out.push({ pid: Number(entry), ppid, command });
      } catch {
        /* it exited while we looked */
      }
    }
    return out;
  }
  if (process.platform === "darwin") {
    const text = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    return text
      .split("\n")
      .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => ({ pid: Number(match[1]), ppid: Number(match[2]), command: match[3]! }));
  }
  return [];
}

/** Every process below `root`, children first. */
export function descendantsOf(root: number, processes: readonly ProcessInfo[] = listProcesses()): ProcessInfo[] {
  const children = new Map<number, ProcessInfo[]>();
  for (const info of processes) children.set(info.ppid, [...(children.get(info.ppid) ?? []), info]);
  const found: ProcessInfo[] = [];
  const queue = [root];
  while (queue.length) {
    for (const child of children.get(queue.shift()!) ?? []) {
      if (child.pid === root || found.some((seen) => seen.pid === child.pid)) continue;
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

/** The targets still running as the same program. A pid the kernel reused
 * for something else does not count, so a late kill can never hit an
 * innocent process. */
export function stillRunning(targets: readonly ProcessInfo[]): ProcessInfo[] {
  if (!targets.length) return [];
  const now = new Map(listProcesses().map((info) => [info.pid, info.command]));
  return targets.filter((info) => now.get(info.pid) === info.command);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** SIGTERM, then SIGKILL after `graceMs`. Resolves with whatever is still
 * running after both (normally nothing). */
export async function reap(targets: readonly ProcessInfo[], graceMs = 2_000): Promise<ProcessInfo[]> {
  const signal = (sig: NodeJS.Signals) => {
    for (const info of stillRunning(targets)) {
      try {
        process.kill(info.pid, sig);
      } catch {
        /* gone already */
      }
    }
  };
  const settle = async (ms: number) => {
    const deadline = Date.now() + ms;
    while (stillRunning(targets).length && Date.now() < deadline) await sleep(50);
  };
  signal("SIGTERM");
  await settle(graceMs);
  signal("SIGKILL");
  await settle(1_000);
  return stillRunning(targets);
}

/** Processes a finished test file must not leave behind: anything under the
 * worker that runs from this checkout (outside node_modules), and any fake
 * CLI from this checkout that was orphaned, meaning its parent is no longer a
 * process from this checkout (init or a subreaper adopted it). A fake whose
 * parent is another live test run in the same checkout is left alone. */
export function leftoverTestProcesses(worker = process.pid, root = REPO_ROOT, processes: readonly ProcessInfo[] = listProcesses()): ProcessInfo[] {
  const fromRepo = (info: ProcessInfo) => info.command.includes(root) && !info.command.includes(`${sep}node_modules${sep}`);
  const fakes = join(root, "server", "testing", "fake-");
  const commandOf = new Map(processes.map((info) => [info.pid, info.command]));
  const orphans = processes.filter((info) => info.command.includes(fakes) && !(commandOf.get(info.ppid) ?? "").includes(root));
  const under = descendantsOf(worker, processes).filter(fromRepo);
  return [...under, ...orphans.filter((orphan) => !under.some((info) => info.pid === orphan.pid))];
}
