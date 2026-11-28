// Find and stop helper processes that were launched from THIS app bundle.
//
// Some helpers deliberately outlive whoever started them. agent-browser runs
// each browser session as a daemon that detaches into its own session/process
// group (so the MCP transport can come and go), and that daemon owns a tree of
// chrome-headless-shell processes. Killing the harness server's process group
// therefore never reaches them. On macOS that is worse than a leak: native
// executables inside Atomic.app check in with LaunchServices under the app's
// own bundle id and bundle URL, and Squirrel.Mac's ShipIt waits for every
// running application matching both before it swaps the bundle. One orphaned
// headless Chrome therefore wedged a 2026-09-25 auto-update indefinitely.
//
// Ownership is decided by executable path: only processes whose command line
// starts with one of the given roots (a directory inside the bundle, or one
// exact executable) are ever signalled. A process group is signalled only when
// its leader is itself one of those processes and it is not our own group.
import { execFile, execFileSync } from "node:child_process";
import path from "node:path";

const PS_ARGS = ["-A", "-o", "pid=,ppid=,pgid=,args="];
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const WINDOWS_PROCESS_COMMAND = "powershell.exe";
const WINDOWS_PROCESS_ARGS = [
  "-NoProfile", "-NonInteractive", "-Command",
  "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,ExecutablePath | ConvertTo-Json -Compress",
];

/** Parse `ps -A -o pid=,ppid=,pgid=,args=` output. Unparseable rows are skipped. */
export function parseProcessTable(text) {
  const rows = [];
  for (const line of String(text ?? "").split("\n")) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*\S)\s*$/u.exec(line);
    if (!match) continue;
    rows.push({ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4] });
  }
  return rows;
}

/** Roots a sweep may match. A directory root owns everything beneath it; a
 * file root owns exactly that executable (with or without arguments). */
export function sweepRoot(target, kind = "directory") {
  const normalized = path.resolve(String(target));
  return { path: normalized, kind };
}

const WINDOWS_PATH = /^[A-Za-z]:\\|^\\\\/u;

function commandMatches(command, root) {
  // Windows paths compare without case and with a backslash separator.
  const windows = WINDOWS_PATH.test(root.path);
  const [text, base] = windows ? [command.toLowerCase(), root.path.toLowerCase()] : [command, root.path];
  const separator = windows ? "\\" : "/";
  if (root.kind === "directory") return text.startsWith(base.endsWith(separator) ? base : `${base}${separator}`);
  return text === base || text.startsWith(`${base} `);
}

/** Parse the JSON from WINDOWS_PROCESS_ARGS. Windows has no process groups
 * and keeps a dead parent's pid on its children, so rows are normalised to
 * what the rest of this module expects: pgid 0 (never a group leader, so each
 * pid is stopped on its own) and ppid 1 when the parent is no longer running.
 * The command is the executable path only; command lines are never read. */
export function parseWindowsProcessTable(text) {
  let parsed;
  try {
    parsed = JSON.parse(String(text ?? "").trim());
  } catch {
    return [];
  }
  const items = (Array.isArray(parsed) ? parsed : [parsed]).filter((item) =>
    item && typeof item === "object" && Number.isInteger(item.ProcessId) && item.ProcessId > 0);
  const running = new Set(items.map((item) => item.ProcessId));
  const rows = [];
  for (const item of items) {
    if (typeof item.ExecutablePath !== "string" || !item.ExecutablePath) continue;
    const parent = Number.isInteger(item.ParentProcessId) ? item.ParentProcessId : 0;
    rows.push({ pid: item.ProcessId, ppid: running.has(parent) ? parent : 1, pgid: 0, command: item.ExecutablePath });
  }
  return rows;
}

/** The processes a sweep may stop: matched by root, never this process, and,
 * with orphansOnly, only those whose parent is gone (re-parented to pid 1). */
export function selectBundleProcesses(processes, { roots, orphansOnly = false, selfPid = process.pid } = {}) {
  if (!Array.isArray(roots) || roots.length === 0) return [];
  return processes.filter((entry) =>
    Number.isInteger(entry.pid) && entry.pid > 1 && entry.pid !== selfPid &&
    (!orphansOnly || entry.ppid === 1) &&
    roots.some((root) => commandMatches(entry.command, root)));
}

/** Signal plan: one signal per owned group whose leader matched, plus the
 * individual pids that are not covered by such a group. */
export function signalTargets(targets, { selfPgid = null } = {}) {
  const groups = new Set();
  for (const entry of targets) {
    if (entry.pgid === entry.pid && entry.pgid > 1 && entry.pgid !== selfPgid) groups.add(entry.pgid);
  }
  const pids = targets
    .filter((entry) => !groups.has(entry.pgid))
    .map((entry) => entry.pid);
  return { groups: [...groups], pids };
}

function isAliveDefault(pid, kill) {
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

function sendAll(plan, signal, kill) {
  for (const group of plan.groups) {
    try { kill(-group, signal); } catch { /* group already gone */ }
  }
  for (const pid of plan.pids) {
    try { kill(pid, signal); } catch { /* already gone */ }
  }
}

function selfPgidFrom(processes, selfPid) {
  return processes.find((entry) => entry.pid === selfPid)?.pgid ?? null;
}

/** SIGTERM the targets (by owned group where possible), wait up to graceMs,
 * then SIGKILL whatever is left. Resolves with what survived. */
export async function terminateProcesses(targets, {
  kill = process.kill.bind(process),
  isAlive = (pid) => isAliveDefault(pid, kill),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  graceMs = 1_500,
  killWaitMs = 1_000,
  selfPgid = null,
} = {}) {
  if (!targets.length) return { signalled: [], survivors: [] };
  const plan = signalTargets(targets, { selfPgid });
  const pids = targets.map((entry) => entry.pid);
  const alive = () => pids.filter((pid) => isAlive(pid));
  const waitFor = async (ms) => {
    const deadline = Date.now() + ms;
    while (alive().length && Date.now() < deadline) await sleep(Math.min(50, Math.max(1, deadline - Date.now())));
    return alive();
  };
  sendAll(plan, "SIGTERM", kill);
  let survivors = await waitFor(graceMs);
  if (survivors.length) {
    sendAll(plan, "SIGKILL", kill);
    for (const pid of survivors) {
      try { kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
    survivors = await waitFor(killWaitMs);
  }
  return { signalled: pids, survivors };
}

function blockFor(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const until = Date.now() + ms;
    while (Date.now() < until) { /* spin: exit handlers cannot await */ }
  }
}

/** The synchronous twin, for process "exit" handlers (normal exit and the
 * uncaught-exception path), where nothing asynchronous can run anymore. */
export function terminateProcessesSync(targets, {
  kill = process.kill.bind(process),
  isAlive = (pid) => isAliveDefault(pid, kill),
  graceMs = 300,
  selfPgid = null,
} = {}) {
  if (!targets.length) return { signalled: [], survivors: [] };
  const plan = signalTargets(targets, { selfPgid });
  const pids = targets.map((entry) => entry.pid);
  sendAll(plan, "SIGTERM", kill);
  const deadline = Date.now() + graceMs;
  while (pids.some((pid) => isAlive(pid)) && Date.now() < deadline) blockFor(25);
  const remaining = pids.filter((pid) => isAlive(pid));
  if (remaining.length) {
    sendAll(plan, "SIGKILL", kill);
    for (const pid of remaining) {
      try { kill(pid, "SIGKILL"); } catch { /* already gone */ }
    }
  }
  return { signalled: pids, survivors: pids.filter((pid) => isAlive(pid)) };
}

/** The process table (`ps`, or PowerShell's CIM listing on Windows), or []
 * when the listing failed. Always execFile with fixed arguments, never a shell. */
export function listProcesses({ platform = process.platform, exec = execFile } = {}) {
  const windows = platform === "win32";
  return new Promise((resolve) => {
    exec(
      windows ? WINDOWS_PROCESS_COMMAND : "ps",
      windows ? WINDOWS_PROCESS_ARGS : PS_ARGS,
      { encoding: "utf8", maxBuffer: PS_MAX_BUFFER, timeout: windows ? 8_000 : 5_000, windowsHide: true },
      (error, stdout) => {
        resolve(error ? [] : windows ? parseWindowsProcessTable(stdout) : parseProcessTable(stdout));
      },
    );
  });
}

export function listProcessesSync({ platform = process.platform, exec = execFileSync } = {}) {
  const windows = platform === "win32";
  try {
    const stdout = exec(
      windows ? WINDOWS_PROCESS_COMMAND : "ps",
      windows ? WINDOWS_PROCESS_ARGS : PS_ARGS,
      { encoding: "utf8", maxBuffer: PS_MAX_BUFFER, timeout: windows ? 4_000 : 2_000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
    );
    return windows ? parseWindowsProcessTable(stdout) : parseProcessTable(stdout);
  } catch {
    return [];
  }
}

function describe(targets) {
  return targets.map((entry) => `${entry.pid}:${path.basename(entry.command.split(" ")[0])}`).join(", ");
}

/** List, select and stop. Never throws: a sweep is a last line of defence. */
export async function sweepBundleProcesses({
  roots,
  orphansOnly = false,
  selfPid = process.pid,
  list = listProcesses,
  terminate = terminateProcesses,
  log = () => {},
  reason = "sweep",
  graceMs,
} = {}) {
  if (!Array.isArray(roots) || roots.length === 0) return { signalled: [], survivors: [] };
  try {
    const processes = await list();
    const targets = selectBundleProcesses(processes, { roots, orphansOnly, selfPid });
    if (!targets.length) return { signalled: [], survivors: [] };
    log(`${reason}: stopping ${targets.length} leftover bundle process(es): ${describe(targets)}`);
    const result = await terminate(targets, { selfPgid: selfPgidFrom(processes, selfPid), ...(graceMs === undefined ? {} : { graceMs }) });
    if (result.survivors.length) log(`${reason}: still running after SIGKILL: ${result.survivors.join(", ")}`);
    return result;
  } catch (error) {
    log(`${reason}: failed: ${error?.message ?? error}`);
    return { signalled: [], survivors: [] };
  }
}

export function sweepBundleProcessesSync({
  roots,
  orphansOnly = false,
  selfPid = process.pid,
  list = listProcessesSync,
  terminate = terminateProcessesSync,
  log = () => {},
  reason = "sweep",
} = {}) {
  if (!Array.isArray(roots) || roots.length === 0) return { signalled: [], survivors: [] };
  try {
    const processes = list();
    const targets = selectBundleProcesses(processes, { roots, orphansOnly, selfPid });
    if (!targets.length) return { signalled: [], survivors: [] };
    log(`${reason}: stopping ${targets.length} leftover bundle process(es): ${describe(targets)}`);
    return terminate(targets, { selfPgid: selfPgidFrom(processes, selfPid) });
  } catch {
    return { signalled: [], survivors: [] };
  }
}

/** What a packaged desktop owns under Contents/Resources that can outlive it:
 * the browser engine (agent-browser daemons and their headless Chrome) and
 * the embedded cua-driver, which also checks in with LaunchServices. */
export function desktopBundleSweepRoots(resourcesPath, platform = process.platform) {
  if (!resourcesPath) return { browser: [], cua: [], orphans: [] };
  const browser = [sweepRoot(path.join(resourcesPath, "browser-engine"), "directory")];
  const cua = platform === "darwin" ? [sweepRoot(path.join(resourcesPath, "cua-driver"), "file")] : [];
  return { browser, cua, orphans: [...browser, ...cua] };
}
