// PATH augmentation for GUI launches — the fix for "CLI not found" when
// the app is opened from Finder (issues #8, #12).
//
// A macOS app launched from Finder inherits a bare PATH
// (/usr/bin:/bin:...): no ~/.local/bin (the claude installer default),
// no /opt/homebrew/bin, and no nvm/volta/asdf shims — those only exist
// in interactive shells. The terminal sees the CLIs; the packaged app
// doesn't. So every spawn of an agent CLI goes through augmentedPath():
// the inherited PATH, plus the well-known install locations that exist
// on this machine, plus (async, best-effort) whatever PATH the user's
// real login shell reports.
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { planSpawn, systemSpawnHost, whichWindows, type SpawnPlan } from "./spawn-command.ts";
import { homedir } from "node:os";
import { delimiter, join, posix, win32 } from "node:path";

/** nvm keeps every node version's bin dir separately; newest first so a
 * CLI installed under the latest node wins. */
function nvmBinDirs(): string[] {
  try {
    const base = join(homedir(), ".nvm", "versions", "node");
    return readdirSync(base)
      .filter((v) => v.startsWith("v"))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((v) => join(base, v, "bin"));
  } catch {
    return [];
  }
}

/** The `prefix=` a person set in ~/.npmrc (`npm config set prefix ...`):
 * `npm install -g` then puts CLIs in `<prefix>/bin`, a directory only their
 * shell's PATH knows about. */
function npmrcPrefixBin(): string[] {
  try {
    const text = readFileSync(join(homedir(), ".npmrc"), "utf8");
    const m = /^\s*prefix\s*=\s*(.+?)\s*$/m.exec(text);
    if (!m?.[1]) return [];
    const prefix = m[1].replace(/^["']|["']$/g, "").replace(/^~(?=$|\/)/, homedir()).replace(/\$\{?HOME\}?/g, homedir());
    return prefix.startsWith("/") ? [join(prefix, "bin")] : [];
  } catch {
    return [];
  }
}

/** Claude Code as the Claude desktop app ships it (macOS). The app keeps a
 * copy of the CLI per version under Application Support and runs it for its
 * Code tab, so a person who installed only the Claude app may still have a
 * working `claude` here. Newest version first. Newer builds wrap it in a
 * small `claude.app` bundle; older ones put the binary straight in the
 * version folder. Last on PATH: a standalone install always wins. */
export function claudeDesktopCliDirs(home = homedir()): string[] {
  if (process.platform !== "darwin") return [];
  const base = join(home, "Library", "Application Support", "Claude", "claude-code");
  try {
    return readdirSync(base)
      .filter((v) => /^\d+\.\d+/.test(v))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .flatMap((v) => [join(base, v, "claude.app", "Contents", "MacOS"), join(base, v)])
      .filter((dir) => existsSync(join(dir, "claude")));
  } catch {
    return [];
  }
}

/** The Claude desktop app (not the CLI) is installed on this Mac. */
export function claudeDesktopAppInstalled(home = homedir()): boolean {
  if (process.platform !== "darwin") return false;
  return existsSync("/Applications/Claude.app") || existsSync(join(home, "Applications", "Claude.app"));
}

/** Node version managers that keep a "default" node outside nvm's layout. */
function nodeManagerDirs(): string[] {
  const home = homedir();
  return [
    join(home, "Library", "Application Support", "fnm", "aliases", "default", "bin"), // fnm on macOS
    join(home, ".local", "share", "fnm", "aliases", "default", "bin"), // fnm (XDG)
    join(home, ".fnm", "aliases", "default", "bin"), // fnm (older)
    join(home, ".local", "share", "mise", "shims"), // mise
    join(home, ".n", "bin"), // n with N_PREFIX=~/.n
    join(home, "Library", "pnpm"), // pnpm add -g on macOS
    join(home, ".local", "share", "pnpm"), // pnpm add -g (XDG)
    join(home, ".yarn", "bin"), // yarn global
  ];
}

function knownDirs(): string[] {
  const home = homedir();
  return [
    join(home, ".local", "bin"), // claude installer default
    join(home, ".npm-global", "bin"), // npm prefix ~/.npm-global (claude, opencode)
    join(home, ".kimi-code", "bin"), // kimi-code installer
    join(home, ".grok", "bin"), // x.ai installer
    join(home, ".opencode", "bin"), // opencode installer
    join(home, ".claude", "local"), // claude "local install"
    "/opt/homebrew/bin", // brew, Apple silicon
    "/usr/local/bin", // brew Intel / classic installs
    "/opt/podman/bin", // Podman's official macOS installer
    join(home, ".volta", "bin"),
    join(home, ".bun", "bin"),
    join(home, ".asdf", "shims"),
    join(home, ".deno", "bin"),
    join(home, "bin"),
    ...nvmBinDirs(),
    ...nodeManagerDirs(),
    ...npmrcPrefixBin(),
    "/opt/local/bin", // MacPorts
    ...claudeDesktopCliDirs(home),
  ];
}

/** Where Atomic looks for a CLI besides the app's own PATH, for the reason
 * it gives when it finds nothing. Only the folders that exist. */
export function searchedInstallDirs(): string[] {
  return scanHostDirs() ? hostInstallDirs() : [];
}

/** Windows equivalents of knownDirs. A GUI app inherits the user PATH at
 * launch, but only at launch: a CLI installed while the app is running is
 * invisible until it restarts, because Windows never pushes PATH changes
 * into a live process. Scanning the standard install locations recovers
 * those without a restart — `~/.grok/bin` (the x.ai installer) and
 * `%APPDATA%\npm` (global npm shims), plus `%LOCALAPPDATA%\agy\bin`, cover
 * every engine we ship an install command for. */
export function windowsInstallDirs(): string[] {
  const home = homedir();
  const appData = process.env.APPDATA ?? join(home, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA ?? join(home, "AppData", "Local");
  return [
    join(appData, "npm"), // npm -g shims: claude, codex
    join(home, ".grok", "bin"), // x.ai installer
    join(localAppData, "agy", "bin"), // Antigravity installer
    join(localAppData, "cursor-agent"), // cursor.com/install?win32=true
    join(localAppData, "Programs", "muse"), // dev.meta.ai/install.ps1 (muse.cmd)
    join(home, ".kimi-code", "bin"), // code.kimi.com install.ps1 (kimi.exe)
    join(localAppData, "qwen-code", "bin"), // Qwen standalone install.ps1 (qwen.cmd)
    join(localAppData, "hermes", "bin"), // Hermes install.ps1 launchers
    join(localAppData, "Programs", "Ollama"), // OllamaSetup.exe default (docs.ollama.com/windows)
    join(home, ".local", "bin"), // claude native installer
    join(home, ".claude", "local"),
    join(home, "bin"), // Factory droid installer (%USERPROFILE%\bin)
    join(home, ".bun", "bin"),
    join(home, ".deno", "bin"),
    join(home, "go", "bin"),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Docker", "Docker", "resources", "bin"), // Docker Desktop installer
  ];
}

let cached: string | null = null;
let probed = false;
let loginShellPath: string | null = null;
let probing: Promise<void> | null = null;
let probeFailed = false;

/** Drop the memoized PATH so the next augmentedPath() rescans. Called when
 * the app re-probes engines, so "check again" can find something installed
 * since launch instead of answering from the PATH we booted with. `probed`
 * must reset too: the login-shell probe merges rc-file PATH entries (e.g.
 * ~/.kimi-code/bin exported from .zshrc) into the cache asynchronously,
 * and without resetting it a rescan would rebuild the cache without those
 * entries and never re-probe — "check again" would permanently lose
 * anything only the login shell's rc file knows about. */
// Directories the app manages itself (its own npm prefix for engines it
// installs from Settings). They go ahead of everything else so an engine
// installed there wins over an older copy elsewhere on PATH.
const registeredDirs: string[] = [];

export function registerPathDir(dir: string): void {
  if (registeredDirs.includes(dir)) return;
  registeredDirs.unshift(dir);
  resetPathCache();
}

/** Directories that only fill gaps: Atomic's own `node` (server/node-runtime.ts)
 * goes last, so a node the person installed always wins over it. */
const fallbackDirs: string[] = [];

export function registerFallbackPathDir(dir: string): void {
  if (fallbackDirs.includes(dir)) return;
  fallbackDirs.push(dir);
  resetPathCache();
}

export function resetPathCache(): void {
  cached = null;
  probed = false;
}

/** Verification fixtures set OMB_HOST_PATH_SCAN=off: they own PATH, and
 * a CLI installed on the host (a Homebrew qwen, say) must never be found. */
function scanHostDirs(): boolean {
  return process.env.OMB_HOST_PATH_SCAN !== "off";
}

function hostInstallDirs(): string[] {
  return (process.platform === "win32" ? windowsInstallDirs() : knownDirs()).filter((d) => existsSync(d));
}

/** Current best PATH, synchronously. Cheap after the first call. */
export function augmentedPath(): string {
  if (cached === null) {
    cached = mergePaths([
      ...registeredDirs.filter((d) => existsSync(d)),
      ...(process.env.OMB_EXTRA_PATH ? process.env.OMB_EXTRA_PATH.split(delimiter) : []),
      ...(process.env.PATH ? process.env.PATH.split(delimiter) : []),
      // Keep the last successful login-shell result while a rescan starts a
      // fresh asynchronous probe. Otherwise resetPathCache() would make
      // rc-only CLIs disappear again for the response that triggered it.
      ...(loginShellPath ? loginShellPath.split(delimiter) : []),
      // Both platforms scan their standard install locations; only the
      // login-shell probe below stays unix-only, since Windows has no
      // equivalent rc file to source.
      ...(scanHostDirs() ? hostInstallDirs() : []),
      ...fallbackDirs.filter((d) => existsSync(d)),
    ]);
  }
  // belt-and-braces: fold in the login shell's PATH once, in the
  // background — catches anything the known-dirs list doesn't (custom
  // rc exports). Never blocks a spawn; the next one benefits.
  if (!probed && !process.env.VITEST && process.platform !== "win32" && scanHostDirs()) {
    probed = true;
    probing = probeLoginShellPath();
  }
  return cached;
}

/** Wait (at most `timeoutMs`) for the login shell's PATH the first time.
 * The probe runs in the background, and an engine check that starts right
 * after launch would otherwise run without it: a `claude` that only the
 * person's .zshrc puts on PATH read as "not installed" on the setup
 * wizard's first screen. Once one probe has answered, later checks use that
 * answer at once while a fresh probe runs. */
export async function loginShellPathReady(timeoutMs = 8_000): Promise<void> {
  augmentedPath();
  if (loginShellPath !== null || !probing) return;
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    probing,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, timeoutMs);
      timer.unref?.();
    }),
  ]);
  if (timer) clearTimeout(timer);
}

/** The login shell probe's outcome, for the setup log. */
export function loginShellPathStatus(): "found" | "pending" | "failed" | "off" {
  if (loginShellPath !== null) return "found";
  if (process.platform === "win32" || !scanHostDirs()) return "off";
  return probeFailed ? "failed" : "pending";
}

function mergePaths(parts: string[]): string {
  return [...new Set(parts.filter(Boolean))].join(delimiter);
}

function probeLoginShellPath(): Promise<void> {
  const shell = process.env.SHELL || "/bin/zsh";
  // -l -i: nvm and friends live in .zshrc/.bashrc, which only interactive
  // shells read. A marker isolates $PATH from any rc-file noise. stdin is
  // closed at once: an rc file that asks something (zsh's "insecure
  // directories" compinit prompt) gets end-of-input instead of holding the
  // probe until it times out. If the interactive shell yields nothing, a
  // plain login shell (.zprofile, .bash_profile) is the second try.
  const run = (args: string[]) =>
    new Promise<string | null>((resolve) => {
      const child = execFile(shell, args, { timeout: 10_000 }, (_err, stdout) => {
        // The marker counts even when the shell exits non-zero (an rc file
        // whose last command failed): the PATH printed is still real.
        const m = /__OMB_PATH__([^\n]*)/.exec(String(stdout ?? ""));
        resolve(m?.[1] ? m[1] : null);
      });
      child.stdin?.end();
    });
  const command = 'printf "__OMB_PATH__%s" "$PATH"';
  return (async () => {
    const found = (await run(["-l", "-i", "-c", command])) ?? (await run(["-l", "-c", command]));
    if (!found) {
      probeFailed = true;
      return;
    }
    probeFailed = false;
    loginShellPath = found;
    // Fallback dirs stay last even behind what the login shell adds.
    cached = mergePaths([
      ...(cached ?? "").split(delimiter).filter((d) => !fallbackDirs.includes(d)),
      ...found.split(delimiter),
      ...fallbackDirs.filter((d) => existsSync(d)),
    ]);
  })();
}

/** Test hook — the cache is process-wide otherwise. */
export function resetPathCacheForTests(): void {
  cached = null;
  probed = false;
  loginShellPath = null;
  probing = null;
  probeFailed = false;
  registeredDirs.length = 0;
  fallbackDirs.length = 0;
}

/** What CLI auto-detect may look at, injected so tests own the filesystem. */
export interface CliDetectHost {
  platform: NodeJS.Platform;
  /** Directories in lookup order: the augmented PATH (which already folds in
   * /opt/homebrew/bin, /usr/local/bin, ~/.local/bin and the rest of knownDirs). */
  pathDirs: string[];
  /** PATHEXT entries on Windows; [""] elsewhere. */
  extensions: string[];
  /** Folders of macOS apps (/Applications, ~/Applications). */
  appRoots: string[];
  exists(path: string): boolean;
  list(dir: string): string[];
}

/** Paths are joined by the host's rules, not the test runner's: a darwin
 * host checked on a Windows CI machine still gets forward slashes. */
const hostJoin = (platform: NodeJS.Platform | string, ...parts: string[]) =>
  (platform === "win32" ? win32 : posix).join(...parts);

/** The bin folders inside installed .app bundles, where an app ships its
 * command-line tool (Electron apps: Contents/Resources/app/bin). Never
 * Contents/MacOS: that holds the app itself, and a case-insensitive disk
 * would match `codex` to the Codex app's own GUI binary. */
export function appBundleBinDirs(host: Pick<CliDetectHost, "platform" | "appRoots" | "exists" | "list">): string[] {
  if (host.platform !== "darwin") return [];
  const dirs: string[] = [];
  for (const root of host.appRoots) {
    let apps: string[];
    try { apps = host.list(root).filter((name) => name.endsWith(".app")).sort(); } catch { continue; }
    for (const app of apps) {
      for (const sub of [["Contents", "Resources", "app", "bin"], ["Contents", "Resources", "bin"]]) {
        const dir = hostJoin(host.platform, root, app, ...sub);
        if (host.exists(dir)) dirs.push(dir);
      }
    }
  }
  return dirs;
}

/** Every `name` binary as absolute paths: PATH order first (first = what a
 * bare name runs), then copies inside app bundles, which a bare name would
 * not find. A path-ish name is echoed back as-is: it already IS a location. */
export function detectCliPaths(name: string, host: CliDetectHost): string[] {
  if (!name || /[\n\r]/.test(name)) return [];
  if (/[/\\]/.test(name) || /^[a-zA-Z]:/.test(name)) return [name];
  const out: string[] = [];
  for (const dir of [...host.pathDirs, ...appBundleBinDirs(host)]) {
    if (!dir) continue;
    for (const ext of host.extensions) {
      const p = hostJoin(host.platform, dir, name + ext);
      if (host.exists(p)) {
        if (!out.includes(p)) out.push(p);
        break;
      }
    }
  }
  return out;
}

/** The real machine, for detectCliPaths. */
export function systemCliDetectHost(): CliDetectHost {
  const scan = scanHostDirs();
  return {
    platform: process.platform,
    pathDirs: augmentedPath().split(delimiter),
    extensions: process.platform === "win32" ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean) : [""],
    appRoots: scan ? ["/Applications", join(homedir(), "Applications")] : [],
    exists: existsSync,
    list: (dir) => readdirSync(dir),
  };
}

/** Every `name` binary on this machine, in the order Settings offers them.
 * Used by the Engines panel's "detected" path and /api/cli-candidates. */
export function findCliCandidates(name: string): string[] {
  return detectCliPaths(name, systemCliDetectHost());
}

// Windows CLI resolution lives in server/spawn-command.ts (planSpawn). This
// module only supplies the PATH it searches: the engines' augmented one.

export type ResolvedSpawn = SpawnPlan;

/** Split a `cli` string into [command, ...fixedArgs] on unquoted whitespace —
 * a mini tokenizer, never a shell. Quotes group segments (paths with spaces,
 * fixed args with spaces); no escapes, no substitution, nothing evaluated. */
export function splitCliString(cli: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote: '"' | "'" | null = null;
  for (const ch of cli.trim()) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Resolve a single command word (no tokenizer) — the platform spawn rules.
 * For programs that are one path, never a configurable "cli" string. */
export function resolveCommand(command: string, args: string[], env?: NodeJS.ProcessEnv): ResolvedSpawn {
  return resolveWord(command, args, env);
}

function resolveWord(cli: string, args: string[], env?: NodeJS.ProcessEnv): ResolvedSpawn {
  if (process.platform !== "win32") return { command: cli, args };
  const envPath = env?.PATH ?? env?.Path;
  const host = systemSpawnHost(env ? { env, path: envPath ?? augmentedPath() } : { path: augmentedPath() });
  return planSpawn(cli, args, host);
}

/** For a command a person pastes into PowerShell: PowerShell runs .cmd and
 * .exe files itself, so on Windows only the file is located (PATHEXT-aware)
 * and never rewritten to an Electron-as-Node or cmd.exe launch that needs
 * an environment variable or verbatim quoting a paste cannot carry. */
export function resolveCliForShell(cli: string, args: string[]): ResolvedSpawn {
  const resolved = resolveCliSpawn(cli, args);
  if (process.platform !== "win32" || (!resolved.env && !resolved.windowsVerbatimArguments)) return resolved;
  const trimmed = cli.trim();
  const [head, ...fixed] = trimmed.includes(" ") && existsSync(trimmed) ? [trimmed] : splitCliString(cli);
  const located = head ? whichWindows(head, systemSpawnHost({ path: augmentedPath() })) : null;
  return { command: located ?? head ?? cli, args: [...fixed, ...args] };
}

export function resolveCliSpawn(cli: string, args: string[], env?: NodeJS.ProcessEnv): ResolvedSpawn {
  // An EXISTING FILE wins over the tokenizer: paths with spaces come from
  // our own candidate list unquoted ("/Applications/My Tools/claude"), and
  // splitting those would shred them. Only a bare word (no spaces) or an
  // explicitly-quoted/wrapper string reaches the split below.
  const trimmed = cli.trim();
  if (trimmed.includes(" ") && existsSync(trimmed)) return resolveWord(trimmed, args, env);
  // A `cli` value may carry fixed leading arguments — wrapper scripts like
  // `/usr/local/bin/ag claude agp` are one string in the Engines panel. ONE
  // tokenizer pass, then resolve the head directly (never re-tokenized: a
  // quoted token may itself contain spaces, so feeding it back through the
  // splitter would shred it). Fixed args go BEFORE invocation args — a
  // wrapper's subcommand must lead (`ag claude agp --help`), or the wrapper
  // swallows the flag itself.
  const split = splitCliString(cli);
  if (split.length > 1 || split[0] !== trimmed) {
    const [head, ...fixed] = split;
    // empty input → hand the raw string to spawn so IT reports the ENOENT
    if (!head) return { command: cli, args };
    return resolveWord(head, [...fixed, ...args], env);
  }
  return resolveWord(cli, args, env);
}
