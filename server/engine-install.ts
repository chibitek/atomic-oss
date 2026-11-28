// Install an engine's command-line app from Settings, on the machine that
// runs this server, as this process's own user, into a directory the app
// owns. No sudo, no shell, no terminal: the package name comes from the
// driver's own install descriptor and never from a request, npm runs with
// a fixed argument list, and the binary is found on the engines' PATH
// afterwards because that directory is registered ahead of everything else.
//
// npm is the copy bundled with the desktop app, run on Electron's own Node,
// when this build has one (server/node-runtime.ts), so a fresh Mac with no
// Node.js can still install Claude Code, Codex and OpenCode in one click.
// Otherwise it is npm on PATH, as on a developer checkout or a server image.
import { existsSync, mkdirSync } from "node:fs";
import { delimiter, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { EngineInstall, EngineInstallProgress } from "./contracts.ts";
import { DATA_DIR, stripWorkspaceCredentialEnv } from "./config.ts";
import { augmentedPath, findCliCandidates, registerPathDir, resetPathCache } from "./env-path.ts";
import { npmLaunch, nodeShimDir, type NpmLaunch } from "./node-runtime.ts";
import { describeProbeFailure, firstRunTimeoutMs, killCliTree, outputTail, probeCli, spawnCli } from "./procs.ts";
import { setupLog } from "./setup-log.ts";

export type InstallProgress = EngineInstallProgress;

const MAX_OUTPUT = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60_000;

/** npm's global prefix for engines the app installs itself. */
export function enginesPrefix(baseDir = DATA_DIR): string {
  return join(baseDir, "tools", "npm");
}

/** Where that prefix puts executables: `bin/` on POSIX, the prefix itself on Windows. */
export function enginesBinDir(baseDir = DATA_DIR, platform: NodeJS.Platform = process.platform): string {
  return platform === "win32" ? enginesPrefix(baseDir) : join(enginesPrefix(baseDir), "bin");
}

/** Called once at boot: engines installed here win over any other copy on PATH. */
export function registerEnginesBinDir(baseDir = DATA_DIR): void {
  registerPathDir(enginesBinDir(baseDir));
}

/** The npm package a driver's own install one-liner names, when it is one. */
export function npmPackageOf(install: EngineInstall | undefined): string | null {
  const line = install?.command?.linux ?? install?.command?.darwin ?? install?.command?.win32;
  const match = line ? /^npm install -g ((?:@[\w.-]+\/)?[\w.-]+)$/.exec(line.trim()) : null;
  return match ? match[1]! : null;
}

/** Bundled npm counts: a fresh Mac has no npm on PATH but can still install. */
export function npmAvailable(): boolean {
  return npmLaunch({ systemNpm: () => findCliCandidates("npm").length > 0 }) !== null;
}

/** What Settings may install for this engine on this machine, or null. A
 * managed engine keeps its own verified download; anything else needs a
 * plain npm package and npm on PATH. */
export function serverInstallFor(install: EngineInstall | undefined, npmPresent: boolean = npmAvailable()): { package: string } | null {
  if (!install || install.managed) return null;
  const pkg = npmPackageOf(install);
  return pkg && npmPresent ? { package: pkg } : null;
}

interface InstallOptions {
  baseDir?: string;
  /** The executable the package must provide; checked after installing. */
  cli?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** PATH for finding npm; the engines' augmented PATH by default. */
  path?: string;
  /** How to run npm; the bundled copy or npm on PATH by default. */
  npm?: NpmLaunch | null;
  /** npm's latest output lines while it runs, for the wizard's Show details. */
  onProgress?: (progress: InstallProgress) => void;
}

const running = new Map<string, Promise<void>>();

/** Install or update one npm engine. Concurrent clicks share one npm run. */
export function installNpmEngine(pkg: string, options: InstallOptions = {}): Promise<void> {
  const key = `${options.baseDir ?? DATA_DIR} ${pkg}`;
  const existing = running.get(key);
  if (existing) return existing;
  const run = installOnce(pkg, options).finally(() => running.delete(key));
  running.set(key, run);
  return run;
}

async function installOnce(pkg: string, options: InstallOptions): Promise<void> {
  const prefix = enginesPrefix(options.baseDir);
  mkdirSync(prefix, { recursive: true });
  const env: NodeJS.ProcessEnv = {
    ...(options.env ?? process.env),
    PATH: options.path ?? augmentedPath(),
    NO_COLOR: "1",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
  };
  // Workspace credentials (xai/box/voice keys) are not npm's to see.
  stripWorkspaceCredentialEnv(env as Record<string, string | undefined>);
  // npm 11 skips a dependency's install script unless the package is named
  // here; the engines that need one (Claude Code) are exactly these.
  const args = ["install", "-g", "--prefix", prefix, "--loglevel=error", `--allow-scripts=${pkg}`, `${pkg}@latest`];
  options.onProgress?.({ phase: "installing", detail: `npm install ${pkg}@latest` });
  setupLog("install", `npm install ${pkg} into ${prefix}`, { subject: pkg });
  let result: { code: number | null; output: string };
  try {
    result = await runNpm(args, env, prefix, options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.npm, (output) =>
      options.onProgress?.({ phase: "installing", detail: outputTail(output) || `npm install ${pkg}@latest` }));
  } catch (error) {
    setupLog("install", "npm did not finish", { subject: pkg, detail: error instanceof Error ? error.message : String(error) });
    throw error;
  }
  if (result.code !== 0) {
    setupLog("install", `npm exited with code ${result.code}`, { subject: pkg, detail: result.output });
    throw new Error(`npm could not install ${pkg} on this computer (exit code ${result.code ?? "unknown"}).${tail(result.output)}`);
  }
  // Whatever the boot registration did, the directory we just filled must
  // be on the engines' PATH from here on.
  registerPathDir(enginesBinDir(options.baseDir));
  resetPathCache();
  if (options.cli) {
    const binDir = enginesBinDir(options.baseDir);
    if (!findCliCandidates(options.cli).some((path) => path.startsWith(binDir))) {
      setupLog("install", `no ${options.cli} command after install`, { subject: pkg, detail: result.output });
      throw new Error(`${pkg} installed, but it did not provide a \`${options.cli}\` command. Check the package name in this engine's install descriptor.`);
    }
    // Installed is not runnable: npm skips a failed optional dependency
    // without an error (Codex ships its Windows .exe that way), and an
    // antivirus can quarantine a new binary. Run it once, as the app will,
    // and say what happened when it does not start.
    options.onProgress?.({ phase: "checking", detail: `${options.cli} --version` });
    const check = await probeCli(options.cli, ["--version"], { timeoutMs: firstRunTimeoutMs(), env: { ...env, PATH: options.path ? [enginesBinDir(options.baseDir), options.path].join(delimiter) : augmentedPath() } });
    if (!check.ok) {
      const why = describeProbeFailure(options.cli, ["--version"], check);
      setupLog("install", "installed, but does not start", { subject: pkg, detail: `${why}\n--- npm output ---\n${outputTail(result.output, 20, 2_000)}` });
      const hint = /optional dependency|Cannot find module|ENOENT|not recognized|is not a valid Win32/i.test(`${check.stderr}\n${check.stdout}`) || check.launchError
        ? process.platform === "win32"
          ? " Part of it is missing. Windows Security sometimes removes a newly downloaded program: check Protection history, then try again."
          : " Part of it is missing. Try again."
        : "";
      throw new Error(`${pkg} installed, but \`${options.cli}\` does not start.${hint}\n${why}`);
    }
    setupLog("install", `installed; ${options.cli} --version: ${outputTail(check.stdout, 1, 120) || "ok"}`, { subject: pkg });
  }
}

function tail(output: string): string {
  const clean = stripVTControlCharacters(output).trim();
  if (!clean) return "";
  const lines = clean.split(/\r?\n/).filter((line) => line.trim()).slice(-6);
  return `\n${lines.join("\n").slice(-600)}`;
}

export function runNpm(
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  timeoutMs: number,
  launch: NpmLaunch | null = npmLaunch(),
  onOutput?: (output: string) => void,
): Promise<{ code: number | null; output: string }> {
  return new Promise((resolveRun, rejectRun) => {
    let child: ReturnType<typeof spawnCli>;
    try {
      if (launch?.source === "bundled") {
        // Install scripts (Claude Code's) run `node`: the shim goes last on
        // PATH so a person's own node still wins when there is one.
        const childEnv = { ...env, ...launch.env, PATH: [env.PATH, nodeShimDir()].filter(Boolean).join(delimiter) };
        child = spawnCli(launch.command, [...launch.args, ...args], { env: childEnv, cwd, stdio: ["pipe", "pipe", "pipe"] });
      } else {
        child = spawnCli("npm", args, { env, cwd, stdio: ["pipe", "pipe", "pipe"] });
      }
    } catch {
      rejectRun(new Error("npm could not start on this server. Install Node.js with npm for the user running Atomic, then try again."));
      return;
    }
    child.stdin.end();
    let output = "";
    const receive = (chunk: Buffer) => {
      // Keep the newest output: npm's error is at the end.
      output = (output + chunk.toString("utf8")).slice(-MAX_OUTPUT);
      onOutput?.(output);
    };
    child.stdout.on("data", receive);
    child.stderr.on("data", receive);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      void killCliTree(child).then((stopped) => {
        rejectRun(new Error(stopped
          ? "The install took too long and was stopped. Check the server's network connection and try again."
          : "The install took too long, but npm could not be confirmed stopped. Ask the server administrator to stop the install process before trying again."));
      });
    }, timeoutMs);
    timer.unref();
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (timedOut) return; // A failed kill is not a failed npm launch.
      clearTimeout(timer);
      rejectRun(new Error(error.code === "ENOENT"
        ? "npm is not installed on this server. Install Node.js with npm for the user running Atomic, then try again."
        : "npm could not start on this server. Check that Node.js is installed for the user running Atomic."));
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) return; // The whole group must stop, not just npm's root.
      resolveRun({ code, output });
    });
  });
}

/** True once something has been installed here, for status pages. */
export function enginesInstalled(baseDir = DATA_DIR): boolean {
  return existsSync(enginesBinDir(baseDir));
}
