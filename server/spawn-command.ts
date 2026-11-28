// The one rule for starting a program on any platform. Every launch site
// (engines, their sign-in runners, npm, MCP servers, git, tailscale, podman,
// adb, ...) goes through planSpawn, directly or via server/procs.ts.
//
// Off Windows this is the identity: the kernel resolves PATH and #!.
//
// On Windows the program is resolved by hand, because:
//   - libuv ignores PATHEXT, so spawn("codex") never finds codex.cmd;
//   - since Node's CVE-2024-27980 fix (Node 18.20+/20.12+/22+, every
//     Electron Atomic ships), spawning a .cmd/.bat without shell:true throws
//     EINVAL synchronously ("spawn EINVAL");
//   - Windows has no #!, so a `#!/usr/bin/env node` script is not runnable;
//   - a PC with no Node.js has no node.exe for an npm shim to call.
//
// So, in order:
//   1. a real .exe/.com runs directly;
//   2. an npm/pnpm .cmd shim is read down to the file it wraps: a native
//      .exe runs directly, a node script runs on node.exe, or, when there is
//      none, on this app's own Electron as Node (ELECTRON_RUN_AS_NODE=1), the
//      same way the bundled npm runs. No cmd.exe is involved, so JSON in argv
//      (claude's --mcp-config) passes through untouched;
//   3. a shim we cannot read is matched against its package.json "bin";
//   4. only then does cmd.exe run it, with every argument escaped for both
//      cmd.exe parses (the cross-spawn rules) and arguments that cannot be
//      escaped at all (line breaks, NUL) refused;
//   5. a bare `#!node` script runs on node the same way as (2).
//
// Pure: everything it reads goes through SpawnHost, so tests drive the
// Windows rules from any OS.
import { closeSync, existsSync, openSync, readdirSync, readFileSync, readSync, statSync } from "node:fs";
import { win32 } from "node:path";

export interface SpawnPlan {
  command: string;
  args: string[];
  /** Variables the launch needs on top of the caller's environment. */
  env?: Record<string, string>;
  /** Set for cmd.exe launches: the command line is already fully quoted. */
  windowsVerbatimArguments?: boolean;
}

export interface SpawnHost {
  platform: NodeJS.Platform;
  /** PATHEXT and ComSpec come from here. */
  env: NodeJS.ProcessEnv;
  /** The directories searched for a bare name. */
  path: string;
  isFile(path: string): boolean;
  readText(path: string): string | null;
  /** Lists a directory's entries, [] when it is missing. */
  listDir(path: string): string[];
  /** This process's executable: Electron in the packaged app. */
  execPath: string;
  /** True when execPath is Electron, so a node script needs ELECTRON_RUN_AS_NODE. */
  electron: boolean;
  /** A script loaded with --require that clears ELECTRON_RUN_AS_NODE inside
   * the child, so it does not leak into programs the engine starts. */
  electronNodeRequire?: string | null;
}

let electronNodeRequire: string | null = null;

/** Called by server/node-runtime.ts once it has written its clear-env script. */
export function registerElectronNodeRequire(script: string | null): void {
  electronNodeRequire = script;
}

function isFileOnDisk(path: string): boolean {
  try {
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

/** The first `bytes` of a file (enough for a #! line), or the whole file. */
function readTextFromDisk(path: string, bytes?: number): string | null {
  if (bytes === undefined) {
    try {
      return readFileSync(path, "utf8");
    } catch {
      return null;
    }
  }
  let fd: number | null = null;
  try {
    fd = openSync(path, "r");
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString("utf8");
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* best effort */
      }
    }
  }
}

/** The real machine. `path` defaults to the environment's own PATH; the
 * engines pass their augmented PATH (server/env-path.ts). */
export function systemSpawnHost(overrides: Partial<SpawnHost> = {}): SpawnHost {
  const env = overrides.env ?? process.env;
  return {
    platform: process.platform,
    env,
    path: env.PATH ?? env.Path ?? "",
    isFile: isFileOnDisk,
    // shims and package.json files are small; a #! check never needs more
    readText: (path) => readTextFromDisk(path, 64 * 1024),
    listDir: (path) => {
      try {
        return existsSync(path) ? readdirSync(path) : [];
      } catch {
        return [];
      }
    },
    execPath: process.execPath,
    electron: Boolean((process.versions as Record<string, string | undefined>).electron),
    electronNodeRequire,
    ...overrides,
  };
}

const { basename, dirname, extname, join } = win32;

function isPathLike(name: string): boolean {
  return /[\\/]/.test(name) || /^[a-zA-Z]:/.test(name);
}

function pathExts(host: SpawnHost): string[] {
  return (host.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
}

/** PATHEXT-aware `which`. An extensionless file is never runnable on
 * Windows, so a PATHEXT hit wins over it: npm installs both `codex` (a sh
 * script) and `codex.cmd` side by side. */
export function whichWindows(name: string, host: SpawnHost): string | null {
  const exts = pathExts(host);
  const probe = (base: string) => {
    const order = extname(base) ? [base, ...exts.map((e) => base + e)] : [...exts.map((e) => base + e), base];
    return order.find((p) => host.isFile(p)) ?? null;
  };
  if (isPathLike(name)) return probe(name);
  for (const dir of host.path.split(";")) {
    if (!dir) continue;
    const hit = probe(join(dir, name));
    if (hit) return hit;
  }
  return null;
}

/** How to run a node script here: node.exe beside the shim, else node.exe on
 * PATH, else this process when it is Node, else Electron as Node. Never a
 * node.cmd (that is a shim too, and Atomic's own node shim is exactly that). */
function nodeLaunch(script: string, near: string, host: SpawnHost): SpawnPlan {
  const local = join(near, "node.exe");
  if (host.isFile(local)) return { command: local, args: [script] };
  const onPath = whichWindows("node.exe", host);
  if (onPath && extname(onPath).toLowerCase() === ".exe") return { command: onPath, args: [script] };
  if (!host.electron) return { command: host.execPath, args: [script] };
  const require = host.electronNodeRequire && host.isFile(host.electronNodeRequire) ? host.electronNodeRequire : null;
  return {
    command: host.execPath,
    args: [...(require ? ["--require", require] : []), script],
    env: { ELECTRON_RUN_AS_NODE: "1" },
  };
}

function hasNodeShebang(file: string, host: SpawnHost): boolean {
  const head = (host.readText(file) ?? "").split("\n", 1)[0] ?? "";
  return /^#!.*\bnode(\.exe)?\b/.test(head);
}

/** A file an npm shim hands to node: a .js/.cjs/.mjs, or an extensionless
 * script with a node #! (opencode-ai's bin/opencode is one). */
function isNodeScript(file: string, host: SpawnHost): boolean {
  return /\.[cm]?js$/i.test(file) || (!extname(file) && hasNodeShebang(file, host));
}

/** npm/pnpm .cmd shims spell their target "%dp0%\..." or "%~dp0\...";
 * whichever of those exists is what the shim runs. */
export function parseCmdShim(shim: string, host: SpawnHost): SpawnPlan | null {
  const text = host.readText(shim);
  if (text === null) return null;
  const dir = dirname(shim);
  // npm's own npm.cmd / npx.cmd name their entry in a variable next to a
  // helper script that is not the CLI.
  const npmEntry = /^SET "NP[MX]_CLI_JS=%~dp0\\([^"]+)"/im.exec(text);
  const targets = [...(npmEntry ? [npmEntry] : []), ...text.matchAll(/"%~?dp0%?\\?([^"]+)"/g)]
    .map((m) => join(dir, m[1]!))
    .filter((p) => host.isFile(p) && basename(p).toLowerCase() !== "node.exe");
  const script = targets.find((p) => isNodeScript(p, host));
  if (script) return nodeLaunch(script, dir, host);
  const exe = targets.find((p) => [".exe", ".com"].includes(extname(p).toLowerCase()));
  return exe ? { command: exe, args: [] } : null;
}

/** The shim's package.json "bin" entry: for a shim we cannot read, look in
 * the node_modules beside it for the package that declares this command. */
export function packageBinFor(shim: string, host: SpawnHost): SpawnPlan | null {
  const dir = dirname(shim);
  const name = basename(shim, extname(shim)).toLowerCase();
  const modules = join(dir, "node_modules");
  const packages = host.listDir(modules).flatMap((entry) =>
    entry.startsWith("@") ? host.listDir(join(modules, entry)).map((sub) => join(modules, entry, sub)) : [join(modules, entry)],
  );
  for (const pkgDir of packages) {
    const raw = host.readText(join(pkgDir, "package.json"));
    if (!raw) continue;
    let pkg: { name?: unknown; bin?: unknown };
    try {
      pkg = JSON.parse(raw) as typeof pkg;
    } catch {
      continue;
    }
    const pkgName = typeof pkg.name === "string" ? pkg.name : "";
    let rel: string | undefined;
    if (typeof pkg.bin === "string") {
      if (pkgName.split("/").pop()?.toLowerCase() === name) rel = pkg.bin;
    } else if (pkg.bin && typeof pkg.bin === "object") {
      const hit = Object.entries(pkg.bin as Record<string, unknown>).find(([key]) => key.toLowerCase() === name);
      if (hit && typeof hit[1] === "string") rel = hit[1];
    }
    if (!rel) continue;
    const target = join(pkgDir, rel);
    if (!host.isFile(target)) continue;
    const ext = extname(target).toLowerCase();
    if (ext === ".exe" || ext === ".com") return { command: target, args: [] };
    return nodeLaunch(target, dir, host);
  }
  return null;
}

// cmd.exe quoting (the rules cross-spawn uses, from
// https://qntm.org/cmd): escape for the program's argv parser first, then
// caret-escape every cmd metacharacter. A .cmd/.bat target re-parses its
// %* once more, so metacharacters are escaped twice for it.
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

export class UnsafeShellArgumentError extends Error {
  code = "EINVAL";
}

/** One argument, quoted for cmd.exe /d /s /c. Line breaks and NUL cannot be
 * carried through cmd.exe at all, so they are refused rather than mangled. */
export function quoteCmdArgument(arg: string, doubleEscape: boolean): string {
  if (/[\r\n\0]/.test(arg)) {
    throw new UnsafeShellArgumentError("an argument contains a line break or NUL, which cmd.exe cannot pass safely");
  }
  // backslashes before a quote double, then the quote is escaped; trailing
  // backslashes double so they do not escape the closing quote
  let quoted = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  quoted = `"${quoted}"`.replace(CMD_META, "^$1");
  return doubleEscape ? quoted.replace(CMD_META, "^$1") : quoted;
}

/** The command word for cmd.exe: a path with spaces or parentheses
 * (C:\Program Files (x86)\...) stays one word. */
export function quoteCmdCommand(command: string): string {
  if (/[\r\n\0"]/.test(command)) throw new UnsafeShellArgumentError("the command path cannot be passed to cmd.exe safely");
  return command.replace(CMD_META, "^$1");
}

/** Run a .cmd/.bat through cmd.exe with a fully escaped command line. */
export function cmdShellPlan(file: string, args: string[], host: SpawnHost): SpawnPlan {
  const isBatch = /\.(cmd|bat)$/i.test(file);
  const line = [quoteCmdCommand(file), ...args.map((a) => quoteCmdArgument(a, isBatch))].join(" ");
  return {
    command: host.env.ComSpec ?? host.env.COMSPEC ?? "cmd.exe",
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}

function withArgs(plan: SpawnPlan, args: string[]): SpawnPlan {
  return { ...plan, args: [...plan.args, ...args] };
}

/** How to start `command args…` on this platform. A name that is not found
 * comes back unchanged, so spawn reports its own ENOENT. */
export function planSpawn(command: string, args: string[], host: SpawnHost = systemSpawnHost()): SpawnPlan {
  if (host.platform !== "win32") return { command, args };
  const file = whichWindows(command, host);
  if (!file) return { command, args };
  const ext = extname(file).toLowerCase();
  if (ext === ".exe" || ext === ".com") return { command: file, args };
  if (ext === ".cmd" || ext === ".bat") {
    const direct = parseCmdShim(file, host) ?? packageBinFor(file, host);
    return direct ? withArgs(direct, args) : cmdShellPlan(file, args, host);
  }
  if (isNodeScript(file, host) || hasNodeShebang(file, host)) return withArgs(nodeLaunch(file, dirname(file), host), args);
  return { command: file, args };
}

/** The options a plan adds, to spread into a spawn/execFile options literal
 * after the caller's own: `{ stdio, env, ...planOptions(plan, env) }`. */
export function planOptions(
  plan: SpawnPlan,
  env?: NodeJS.ProcessEnv,
): { env?: NodeJS.ProcessEnv; windowsHide: true; windowsVerbatimArguments?: true } {
  return {
    ...(plan.env ? { env: { ...(env ?? process.env), ...plan.env } } : {}),
    windowsHide: true,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true as const } : {}),
  };
}

/** Spawn options for a plan: the plan's extra env on top of the caller's,
 * no console window, and verbatim arguments for cmd.exe launches. */
export function spawnOptionsFor<T extends { env?: NodeJS.ProcessEnv; windowsHide?: boolean; windowsVerbatimArguments?: boolean }>(
  plan: SpawnPlan,
  options: T,
): T {
  return {
    ...options,
    ...(plan.env ? { env: { ...(options.env ?? process.env), ...plan.env } } : {}),
    windowsHide: true,
    ...(plan.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  };
}
