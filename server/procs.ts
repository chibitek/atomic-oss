// Cross-platform process spawning for the agent CLIs. Four Windows
// differences are exposed to drivers through this module:
//   1. CreateProcess can't exec npm .cmd/.bat shims or node-shebang scripts
//      directly. env-path resolves those to their real .exe / `node script`
//      entry without a shell, so quoting-sensitive JSON argv stays intact.
//   2. No process-group kill (kill(-pid) is POSIX) — taskkill /T reaps the
//      whole tree, CLI + its spawned MCP proxies alike.
//   3. Console apps spawned from the GUI shell flash a console window
//      unless windowsHide is set.
//   4. CreateProcess has a 32,767-character command-line limit. Keep prompt
//      bodies on stdin or in private files and fail clearly if a future
//      driver accidentally puts one back in argv.
import {
  spawn,
  spawnSync,
  execFile,
  type ChildProcess,
  type ChildProcessByStdio,
  type ExecFileException,
  type ExecFileOptions,
  type SpawnOptions,
  type SpawnSyncOptions,
  type SpawnSyncReturns,
} from "node:child_process";
import type { Readable, Writable } from "node:stream";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { resolveCliSpawn, resolveCommand, type ResolvedSpawn } from "./env-path.ts";
import { spawnOptionsFor } from "./spawn-command.ts";

export function resolveCli(cli: string, args: string[] = [], env?: NodeJS.ProcessEnv): ResolvedSpawn {
  return resolveCliSpawn(cli, args, env);
}

/** Leave headroom below CreateProcess' 32,767 UTF-16 code-unit limit for
 * libuv's quoting and environment-specific executable expansion. */
export const WINDOWS_SAFE_COMMAND_LINE_CHARS = 30_000;

/** Conservative size of the command line libuv will give CreateProcess.
 * JSON string quoting escapes every slash/quote case Windows quoting needs,
 * so this can over-count but cannot hide a dangerous launch. */
export function estimatedWindowsCommandLineChars(resolved: ResolvedSpawn): number {
  return [resolved.command, ...resolved.args].reduce(
    (total, value) => total + JSON.stringify(value).length + 1,
    0,
  );
}

export function assertSafeCliArgv(
  resolved: ResolvedSpawn,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "win32") return;
  if (estimatedWindowsCommandLineChars(resolved) <= WINDOWS_SAFE_COMMAND_LINE_CHARS) return;
  const error = new Error(
    "agent CLI launch arguments exceed Windows' safe command-line limit; pass large prompts through stdin or a file",
  ) as NodeJS.ErrnoException;
  error.code = "ENAMETOOLONG";
  throw error;
}

// Only spawnCli establishes a private POSIX group. A plain spawned child
// (for example inside an MCP gate) may share our own group: never signal it.
const cliGroups = new WeakSet<ChildProcess>();
const stopping = new WeakMap<ChildProcess, Promise<boolean>>();

export function spawnCli(
  cli: string,
  args: string[],
  opts: SpawnOptions,
): ChildProcessByStdio<Writable, Readable, Readable> {
  const resolved = resolveCli(cli, args);
  assertSafeCliArgv(resolved);
  const child = spawn(resolved.command, resolved.args, {
    ...spawnOptionsFor(resolved, opts),
    // posix: own process group so kill(-pid) reaps child MCP servers;
    // win32: taskkill /T does the reaping instead (see killCliTree)
    ...(process.platform === "win32" ? { windowsHide: true } : { detached: true }),
  }) as ChildProcessByStdio<Writable, Readable, Readable>; // callers always pipe all three
  if (process.platform !== "win32") cliGroups.add(child);

  // A write to a dying child's stdin fails differently per platform, and one
  // of the ways is fatal. On POSIX the kill is synchronous, the stream is
  // already destroyed by the time anything writes, and the write throws into
  // the caller's try/catch. On Windows killCliTree goes through taskkill — a
  // subprocess — so there is a window where the child is dead but its pipe is
  // not, and a write during it errors *asynchronously* on the stream. No
  // driver listens for that, an unlistened stream error is an uncaught
  // exception, and the whole harness exits over one dead CLI. The error
  // carries no information the drivers don't already get from `close`, which
  // is where every one of them settles the turn — so it is swallowed, not
  // logged.
  child.stdin?.on("error", () => {});
  return child;
}

export function execCli(
  cli: string,
  args: string[],
  opts: ExecFileOptions,
  cb: (err: Error | null, stdout: string, stderr?: string) => void,
): void {
  let resolved: ResolvedSpawn;
  try {
    resolved = resolveCli(cli, args);
    assertSafeCliArgv(resolved);
  } catch (error) {
    queueMicrotask(() => cb(error instanceof Error ? error : new Error(String(error)), "", ""));
    return;
  }
  runBounded(resolved, opts, cb);
}

/** What a bounded run reports: execFile's error shape (code is the exit
 * status, or an errno string for a launch failure; killed after a timeout),
 * plus the output, so a caller can say what went wrong. */
export type BoundedError = Error & {
  code?: number | string | null;
  killed?: boolean;
  signal?: NodeJS.Signals | null;
  cmd?: string;
  stdout?: string;
  stderr?: string;
};

const CLOSE_GRACE_MS = 1_000;

/** execFile for engine checks, with the whole process tree in scope. A CLI
 * often hands its work to a helper (codex.js starts codex.exe; an npm shim's
 * Node starts the real binary). On a timeout execFile stops only the process
 * it started: on Windows there are no process groups and no signal
 * forwarding, so the helper keeps running, holding its .exe open (the next
 * `npm install` of that engine then fails to replace it) and one more is
 * left behind on every check. Here a timeout stops the whole tree (taskkill
 * /T, or the POSIX group) and answers at once; a normal exit waits only
 * briefly for output still in the pipes. stdin is closed: a check never
 * needs input, and a CLI that waits for some must not wait on us. */
function runBounded(
  resolved: ResolvedSpawn,
  opts: ExecFileOptions,
  cb: (err: BoundedError | null, stdout: string, stderr: string) => void,
): ChildProcess | null {
  const cmd = [resolved.command, ...resolved.args].join(" ");
  const maxBuffer = typeof opts.maxBuffer === "number" ? opts.maxBuffer : 1024 * 1024;
  const timeout = typeof opts.timeout === "number" && opts.timeout > 0 ? opts.timeout : 0;
  let child: ChildProcess;
  try {
    child = spawn(resolved.command, resolved.args, {
      ...spawnOptionsFor(resolved, { cwd: opts.cwd, env: opts.env }),
      stdio: ["ignore", "pipe", "pipe"],
      ...(process.platform === "win32" ? {} : { detached: true }),
    });
  } catch (error) {
    const err = (error instanceof Error ? error : new Error(String(error))) as BoundedError;
    queueMicrotask(() => cb(err, "", ""));
    return null;
  }
  if (process.platform !== "win32") cliGroups.add(child);
  let stdout = "";
  let stderr = "";
  let bytes = 0;
  let done = false;
  let timer: NodeJS.Timeout | undefined;
  let grace: NodeJS.Timeout | undefined;
  const finish = (err: BoundedError | null) => {
    if (done) return;
    done = true;
    if (timer) clearTimeout(timer);
    if (grace) clearTimeout(grace);
    if (err) Object.assign(err, { cmd, stdout, stderr });
    cb(err, stdout, stderr);
  };
  const stop = (err: BoundedError) => {
    void killCliTree(child, 1_000).catch(() => false);
    finish(err);
  };
  const receive = (which: "out" | "err") => (chunk: Buffer) => {
    if (done) return;
    bytes += chunk.length;
    const text = chunk.toString("utf8");
    if (which === "out") stdout += text;
    else stderr += text;
    if (bytes > maxBuffer) {
      stop(Object.assign(new Error(`${which === "out" ? "stdout" : "stderr"} maxBuffer length exceeded`), {
        code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        killed: true,
        signal: null,
      }));
    }
  };
  child.stdout?.on("data", receive("out"));
  child.stderr?.on("data", receive("err"));
  child.once("error", (error) => finish(error as BoundedError));
  const exited = (code: number | null, signal: NodeJS.Signals | null) => {
    if (done) return;
    const err = code === 0 && !signal
      ? null
      : Object.assign(new Error(`Command failed: ${cmd}\n${stderr}`), { code, killed: false, signal });
    if (grace) return;
    // Output still in flight is read until the pipes close, or briefly.
    grace = setTimeout(() => finish(err as BoundedError | null), CLOSE_GRACE_MS);
    grace.unref?.();
    child.once("close", () => finish(err as BoundedError | null));
  };
  child.once("exit", exited);
  if (timeout) {
    timer = setTimeout(() => {
      stop(Object.assign(new Error(`Command timed out after ${timeout}ms: ${cmd}`), { code: null, killed: true, signal: "SIGTERM" as NodeJS.Signals }));
    }, timeout);
    timer.unref?.();
  }
  return child;
}

/** One check of an installed program (`--version`, `login status`), as data. */
export interface ProbeResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  /** Exit status, or null when it never exited on its own. */
  exitCode: number | null;
  timedOut: boolean;
  /** A launch failure's errno ("ENOENT", "EACCES", "EINVAL"). */
  launchError?: string;
  ms: number;
}

/** How long the first run of a just-installed CLI may take. Detection probes
 * stay short, but the first launch of a new binary is slow: Windows Defender
 * scans it before it starts, and single-file builds (Kimi's 54 MB kimi.exe)
 * unpack themselves on that first run. An install checks with this deadline
 * once, so detection afterwards meets a warm binary. */
export function firstRunTimeoutMs(platform: NodeJS.Platform = process.platform): number {
  return platform === "win32" ? 60_000 : 20_000;
}

/** Run `cli args` the way the engines run it, bounded by `timeoutMs`. Never
 * rejects and never outlives its timeout. */
export function probeCli(cli: string, args: string[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv; cwd?: string }): Promise<ProbeResult> {
  const started = Date.now();
  return new Promise((resolveProbe) => {
    execCli(cli, args, { timeout: options.timeoutMs, env: options.env, cwd: options.cwd, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      const err = error as BoundedError | null;
      resolveProbe({
        ok: !err,
        stdout,
        stderr: stderr ?? "",
        exitCode: typeof err?.code === "number" ? err.code : err ? null : 0,
        timedOut: Boolean(err?.killed) && err?.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER",
        ...(typeof err?.code === "string" && err.code !== "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? { launchError: err.code } : {}),
        ms: Date.now() - started,
      });
    });
  });
}

/** The last few non-empty lines of a program's output, for Show details. */
export function outputTail(text: string, lines = 8, chars = 800): string {
  return stripVTControlCharacters(text).split(/\r?\n/).map((line) => line.trimEnd()).filter((line) => line.trim()).slice(-lines).join("\n").slice(-chars);
}

/** Keep the exception heading even when a long stack pushes it out of the tail. */
export function failureOutput(text: string): string {
  const clean = stripVTControlCharacters(text);
  const heading = clean.split(/\r?\n/).find(line => /^\s*(?:[\w.]*Error(?:\s*\[[^\]]+\])?|ERR_[A-Z_]+):/.test(line));
  const tail = outputTail(clean);
  return heading && !tail.includes(heading.trim())
    ? `${heading.trim().slice(0, 800)}\n${tail}` : tail;
}

/** A failed probe in plain words: what was run and what happened. The
 * output tail follows on its own lines, for Show details. */
export function describeProbeFailure(cli: string, args: string[], probe: ProbeResult): string {
  const command = `\`${[cli, ...args].join(" ")}\``;
  let head: string;
  if (probe.launchError === "ENOENT") head = `\`${cli}\` isn't installed, or isn't on this app's PATH`;
  else if (probe.launchError) head = `${command} could not start (${probe.launchError})`;
  else if (probe.timedOut) head = `${command} did not answer within ${Math.round(probe.ms / 1000)} seconds and was stopped. An antivirus scan of a newly installed program can do this; try again in a minute`;
  else head = `${command} failed (exit code ${probe.exitCode ?? "unknown"})`;
  const tail = failureOutput(`${probe.stderr}\n${probe.stdout}`);
  return tail ? `${head}:\n${tail}` : head;
}

// The same resolution for programs that are not agent CLIs (npm, git,
// tailscale, podman, adb, MCP servers, ...). No private process group: these
// are short commands or children whose owners stop them directly. `opts.env`
// PATH is the one searched when given; the engines' augmented PATH otherwise.

/** spawn(), with the Windows rules from server/spawn-command.ts. */
export function spawnCommand(command: string, args: string[], opts: SpawnOptions = {}): ChildProcess {
  const resolved = resolveCommand(command, args, opts.env);
  return spawn(resolved.command, resolved.args, spawnOptionsFor(resolved, opts));
}

/** execFile(), with the Windows rules from server/spawn-command.ts. */
export function execFileCommand(
  command: string,
  args: string[],
  opts: ExecFileOptions,
  cb: (err: ExecFileException | null, stdout: string, stderr: string) => void,
): ChildProcess | null {
  let resolved: ResolvedSpawn;
  try {
    resolved = resolveCommand(command, args, opts.env);
  } catch (error) {
    queueMicrotask(() => cb((error instanceof Error ? error : new Error(String(error))) as ExecFileException, "", ""));
    return null;
  }
  return execFile(resolved.command, resolved.args, { ...spawnOptionsFor(resolved, opts), encoding: "utf8" }, (err, stdout, stderr) =>
    cb(err, String(stdout ?? ""), String(stderr ?? "")),
  );
}

/** execFileCommand as a promise of stdout/stderr; rejects like execFile. */
export function execFileCommandAsync(
  command: string,
  args: string[],
  opts: ExecFileOptions = {},
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFileCommand(command, args, opts, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
  });
}

/** spawnSync(), with the Windows rules from server/spawn-command.ts. */
export function spawnSyncCommand(command: string, args: string[], opts: SpawnSyncOptions = {}): SpawnSyncReturns<string | Buffer> {
  const resolved = resolveCommand(command, args, opts.env);
  return spawnSync(resolved.command, resolved.args, spawnOptionsFor(resolved, opts));
}

/** Human wording for a failed CLI spawn.
 *
 * Node reports these as bare errno strings — "spawn grok ENOENT" — which
 * reads as a crash. On a CLI spawn the common codes mean exactly one thing
 * each, and both are setup problems the user can fix, so say which. The
 * `setup` flag lets the UI offer "Install" instead of a "Retry" that is
 * guaranteed to fail the same way. */
type SpawnFailure = { message: string; setup: boolean };

export function describeSpawnFailure(err: NodeJS.ErrnoException, cli: string): SpawnFailure {
  if (err.code === "ENOENT")
    return { message: `\`${cli}\` isn't installed, or isn't on this app's PATH`, setup: true };
  if (err.code === "EACCES" || err.code === "EPERM")
    return { message: `\`${cli}\` isn't executable — check its file permissions`, setup: true };
  if (err.code === "ENAMETOOLONG")
    return {
      message: `\`${cli}\` received too much launch data for Windows; update this provider or pass its prompt through stdin/a file`,
      setup: false,
    };
  if (err.code === "EBUSY" || err.code === "ETXTBSY")
    return {
      message: `\`${cli}\` could not start because its program file was in use (an update or an antivirus scan may have been holding it)`,
      setup: false,
    };
  if (err.code === "EMFILE" || err.code === "ENFILE" || err.code === "EAGAIN")
    return { message: `\`${cli}\` could not start because this computer was out of process or file handles at that moment`, setup: false };
  if (err.code === "UNKNOWN" || err.code === "EINVAL")
    return {
      message: `\`${cli}\` could not start; Windows refused to run it (${err.code}). Antivirus or app-control software may have blocked it`,
      setup: false,
    };
  return { message: `\`${cli}\` could not start (${err.code ?? err.message})`, setup: false };
}

/** Whether a failed CLI spawn is worth one more launch a moment later.
 *
 * Some causes clear on their own: the program file is briefly in use or
 * being replaced (Claude Code updates itself in place, and on Windows an
 * antivirus scan of a fresh .exe holds it open), or the machine was out of
 * handles. A missing file counts only when the file was there when the
 * launch was planned (`targetExisted`): then it was being swapped, not
 * uninstalled, and a launch that never had a file fails at once. */
export function spawnFailureIsTransient(err: NodeJS.ErrnoException, targetExisted: boolean): boolean {
  switch (err.code) {
    case "EBUSY":
    case "ETXTBSY":
    case "EAGAIN":
    case "EMFILE":
    case "ENFILE":
    case "UNKNOWN":
      return true;
    case "ENOENT":
    case "EACCES":
    case "EPERM":
      return targetExisted;
    default:
      return false;
  }
}

/** Stop an owned CLI group, including helpers after its root exits. timeoutMs
 * is the TERM grace period; SIGKILL gets one further second to settle. Helpers
 * that deliberately detach into another group are outside this ownership. */
export function killCliTree(child: ChildProcess, timeoutMs = 5_000): Promise<boolean> {
  const existing = stopping.get(child);
  if (existing) return existing;
  const pid = child.pid;
  if (!pid) return Promise.resolve(true);
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return Promise.resolve(false);

  const run = stopCliTree(child, pid, Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 5_000);
  stopping.set(child, run);
  // A failed attempt may be retried. Remember success so a delayed caller
  // cannot signal a reused PID/group after this child's group disappeared.
  void run.then((stopped) => { if (!stopped) stopping.delete(child); });
  return run;
}

async function stopCliTree(child: ChildProcess, pid: number, timeoutMs: number): Promise<boolean> {
  const exited = () => child.exitCode !== null || child.signalCode !== null;
  if (process.platform !== "win32") {
    const group = cliGroups.has(child);
    const settled = () => {
      if (!exited()) return false;
      if (!group) return true;
      try {
        process.kill(-pid, 0);
        return false;
      } catch (error) {
        // EPERM and other failures do not prove that the group is gone.
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    };
    const signal = (value: NodeJS.Signals) => {
      try {
        if (group) process.kill(-pid, value);
        else child.kill(value);
      } catch {
        try { child.kill(value); } catch { /* report uncertainty below */ }
      }
    };
    const wait = async (ms: number) => {
      const deadline = Date.now() + ms;
      while (!settled()) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return false;
        await new Promise((resolve) => setTimeout(resolve, Math.min(25, remaining)));
      }
      return true;
    };
    if (settled()) return true;
    signal("SIGTERM");
    if (await wait(timeoutMs)) return true;
    signal("SIGKILL");
    return wait(1_000);
  }

  if (exited()) return true;

  return new Promise((resolve) => {
    let timer: NodeJS.Timeout;
    let finished = false;
    const done = (stopped: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      child.off("close", closed);
      child.off("exit", closed);
      resolve(stopped);
    };
    const closed = () => done(true);
    child.once("close", closed);
    timer = setTimeout(() => done(false), timeoutMs);
    timer.unref?.();

    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, (err) => {
      if (finished) return;
      if (!err) {
        // taskkill can finish before Node observes the process exit. Do not
        // report success until both have happened; callers may rename the
        // executable immediately. Conversely, inherited pipes can delay
        // close after exit, so a confirmed exit need not wait for those pipes.
        if (exited()) done(true);
        else child.once("exit", closed);
        return;
      }
      try {
        // taskkill is unavailable or the tree lookup failed. At least stop
        // the process we own instead of leaving the entire turn running.
        child.kill();
      } catch {
        /* already gone */
      }
      // taskkill /T also fails when one process in the tree could not be stopped; that one may still hold the pipes the CLI
      // inherited, so "close" never comes. The CLI itself exiting is what counts.
      if (exited()) done(true);
      else child.once("exit", closed);
    });
  });
}

/** Per-turn broker channel: unix socket on POSIX, named pipe on Windows
 * (Node can't listen on a filesystem socket path there — EACCES). */
export function brokerSocketPath(dataDir: string, tag: string): string {
  return process.platform === "win32"
    // Named pipes share a global namespace; DATA_DIR cannot isolate two
    // concurrent app instances the way a POSIX socket directory does.
    ? `\\\\.\\pipe\\openmausbot-perm-${process.pid}-${tag}`
    : join(dataDir, `perm-${tag}.sock`);
}
