// The Node.js runtime Atomic uses to install and run npm-based engines
// (Claude Code, Codex, OpenCode) on a Mac that has never had Node.js.
//
// Nothing extra is shipped for Node itself: the packaged desktop app already
// runs this server on Electron's own Node (ELECTRON_RUN_AS_NODE), so the same
// executable runs npm. npm ships as the pinned, SHA-512-checked registry
// tarball in Resources/npm (scripts/prepare-npm.mjs) and is extracted on
// first use into <data>/tools/npm-runtime/<version> (server/bundled-npm.ts).
// See docs/chibitek/bundled-node.md.
//
// Order of preference for npm: the bundled copy, then npm on PATH (a
// developer checkout or a server image). Engines installed with npm start
// through `#!/usr/bin/env node`, so the app also writes a tiny `node` shim
// that runs Electron as Node. It sits at the END of the engines' PATH: a
// node the person installed themselves always wins.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ensureBundledNpm } from "./bundled-npm.ts";
import { DATA_DIR } from "./config.ts";
import { findCliCandidates, registerFallbackPathDir } from "./env-path.ts";
import { registerElectronNodeRequire, systemSpawnHost } from "./spawn-command.ts";

export interface NpmLaunch {
  /** The executable to spawn: Electron/Node for the bundled copy, `npm` otherwise. */
  command: string;
  /** Arguments that come before npm's own (the npm-cli.js path for the bundle). */
  args: string[];
  /** Extra environment the launch needs (ELECTRON_RUN_AS_NODE for the bundle). */
  env: Record<string, string>;
  source: "bundled" | "system";
}

export interface RuntimeHost {
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  /** True when this process is Electron running as Node. */
  electron?: boolean;
  platform?: NodeJS.Platform;
  exists?: (path: string) => boolean;
  /** npm on PATH, for the fallback; injectable for tests. */
  systemNpm?: () => boolean;
  /** Atomic's data folder, where the bundled npm is extracted. */
  baseDir?: string;
  /** The extracted bundled npm's npm-cli.js, or null; injectable for tests. */
  bundledNpm?: (resourcesPath: string, baseDir: string) => string | null;
}

const isElectron = () => Boolean((process.versions as Record<string, string | undefined>).electron);

/** The bundled npm entry point, when this build ships one: an explicit
 * OMB_BUNDLED_NPM_CLI, else the Resources/npm archive, extracted (once) into
 * the data folder. A bad archive is logged and treated as no bundle, so npm
 * on PATH can still be used. */
export function bundledNpmCli(host: RuntimeHost = {}): string | null {
  const env = host.env ?? process.env;
  const exists = host.exists ?? existsSync;
  if (env.OMB_BUNDLED_NPM_CLI && exists(env.OMB_BUNDLED_NPM_CLI)) return env.OMB_BUNDLED_NPM_CLI;
  if (!env.OMB_RESOURCES_PATH) return null;
  const extract = host.bundledNpm ?? ((resourcesPath, baseDir) => ensureBundledNpm({ resourcesPath, baseDir }));
  try {
    return extract(env.OMB_RESOURCES_PATH, host.baseDir ?? DATA_DIR);
  } catch (error) {
    console.error(`[node-runtime] bundled npm unavailable: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

/** How to run npm on this machine, or null when there is no npm at all. */
export function npmLaunch(host: RuntimeHost = {}): NpmLaunch | null {
  const cli = bundledNpmCli(host);
  const electron = host.electron ?? isElectron();
  if (cli) {
    // npm on Electron gets the same preload as every engine script: no
    // ELECTRON_RUN_AS_NODE leaking into what it starts, and on Windows no
    // console window for the install scripts it runs.
    const preload = electron ? systemSpawnHost().electronNodeRequire : null;
    const usePreload = Boolean(preload && (host.exists ?? existsSync)(preload));
    return {
      command: host.execPath ?? process.execPath,
      args: usePreload ? ["--require", preload!, cli] : [cli],
      env: electron ? { ELECTRON_RUN_AS_NODE: "1" } : {},
      source: "bundled",
    };
  }
  const systemNpm = host.systemNpm ?? (() => findCliCandidates("npm").length > 0);
  return systemNpm() ? { command: "npm", args: [], env: {}, source: "system" } : null;
}

/** Where the `node` shim lives. */
export function nodeShimDir(baseDir: string = DATA_DIR): string {
  return join(baseDir, "tools", "node", "bin");
}

/** Loaded with --require so ELECTRON_RUN_AS_NODE does not leak into what an
 * engine starts: another Electron app (an editor a bot opens) would otherwise
 * start as bare Node instead of as itself.
 *
 * Except Atomic itself: a CLI that re-runs its own runtime (Gemini relaunches
 * `process.execPath` with more memory; fork() always does) must get Node
 * again, not a second Atomic window. Every async child_process call goes
 * through ChildProcess.prototype.spawn (sync calls do not), so it is put back there
 * for exactly that one executable. */
export const CLEAR_ENV_SCRIPT = `"use strict";
// Written by Atomic: runs engines on Atomic's own Node.js (see server/node-runtime.ts).
const self = process.execPath;
delete process.env.ELECTRON_RUN_AS_NODE;
try {
  const { ChildProcess } = require("node:child_process");
  const same = (file) => typeof file === "string" &&
    (process.platform === "win32" ? file.toLowerCase() === self.toLowerCase() : file === self);
  const spawn = ChildProcess.prototype.spawn;
  const audit = process.env.OMB_SPAWN_AUDIT;
  ChildProcess.prototype.spawn = function (options) {
    if (options && same(options.file) && Array.isArray(options.envPairs) &&
        !options.envPairs.some((pair) => /^ELECTRON_RUN_AS_NODE=/i.test(pair))) {
      options.envPairs.push("ELECTRON_RUN_AS_NODE=1");
    }
    // Atomic.exe is a windowed program, so a script it runs as Node has no
    // console; every console program that script starts (codex.js starting
    // codex.exe, npm running an install script) would get a new, visible
    // console window. Hide them all, as the server hides its own.
    if (options && process.platform === "win32") options.windowsHide = true;
    if (audit && options) {
      try {
        require("node:fs").appendFileSync(audit, JSON.stringify({ from: "engine-script", pid: process.pid, kind: "async",
          file: String(options.file), args: (options.args || []).slice(1, 5).map((a) => String(a).slice(0, 160)),
          windowsHide: Boolean(options.windowsHide), detached: Boolean(options.detached), stdio: "" }) + "\\n");
      } catch {}
    }
    return spawn.call(this, options);
  };
  // The synchronous ones do not pass through ChildProcess.prototype.spawn.
  if (process.platform === "win32") {
    const cp = require("node:child_process");
    for (const name of ["spawnSync", "execFileSync", "execSync"]) {
      const original = cp[name];
      if (typeof original !== "function") continue;
      cp[name] = function (...args) {
        const at = args.findIndex((arg, index) => index > 0 && arg && typeof arg === "object" && !Array.isArray(arg));
        if (at === -1) args.push({ windowsHide: true });
        else args[at] = { ...args[at], windowsHide: true };
        return original.apply(this, args);
      };
    }
  }
} catch {
  // a runtime without this internal: clearing the variable still holds
}
`;

/** The shim's text for this platform, optionally always running `script`.
 * Quoted paths; no user input. */
export function nodeShimScript(execPath: string, clearScript: string, platform: NodeJS.Platform = process.platform, script?: string): string {
  if (platform === "win32") {
    return `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${execPath}" --require "${clearScript}"${script ? ` "${script}"` : ""} %*\r\n`;
  }
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/sh",
    "# Atomic's own Node.js: the app's runtime, used only when no other node is on PATH.",
    `ELECTRON_RUN_AS_NODE=1 exec ${quote(execPath)} --require ${quote(clearScript)}${script ? ` ${quote(script)}` : ""} "$@"`,
    "",
  ].join("\n");
}

/** Write (or refresh) the `node` shim when this server runs on Electron, and
 * put it at the end of the engines' PATH. A no-op on plain Node, where
 * process.execPath already is a real node that npm found on PATH. */
export function ensureNodeShim(host: RuntimeHost = {}): string | null {
  const electron = host.electron ?? isElectron();
  if (!electron) return null;
  const platform = host.platform ?? process.platform;
  const execPath = host.execPath ?? process.execPath;
  const dir = nodeShimDir(host.baseDir);
  const clear = join(dir, "clear-run-as-node.cjs");
  const shim = join(dir, platform === "win32" ? "node.cmd" : "node");
  const text = nodeShimScript(execPath, clear, platform);
  try {
    mkdirSync(dir, { recursive: true });
    if (readIf(clear) !== CLEAR_ENV_SCRIPT) writeFileSync(clear, CLEAR_ENV_SCRIPT, { mode: 0o644 });
    // The app may have moved (a new version in /Applications): rewrite then.
    if (readIf(shim) !== text) writeFileSync(shim, text, { mode: 0o755 });
  } catch {
    return null;
  }
  registerFallbackPathDir(dir);
  // Windows engines run as `Atomic.exe <script>` when no node.exe exists
  // (server/spawn-command.ts): the same clear-env script keeps
  // ELECTRON_RUN_AS_NODE out of whatever they start.
  registerElectronNodeRequire(clear);
  return dir;
}

/** `npx` beside the `node` shim, from the npm Atomic ships, so an MCP server
 * published on npm starts on a computer with no Node.js of its own. Last on
 * PATH like the shim, so the person's own npx always wins. */
export function ensureNpxShim(host: RuntimeHost = {}): string | null {
  const cli = bundledNpmCli(host);
  if (!cli || !(host.electron ?? isElectron())) return null;
  const platform = host.platform ?? process.platform;
  const dir = nodeShimDir(host.baseDir);
  const npx = join(dirname(cli), "npx-cli.js");
  const shim = join(dir, platform === "win32" ? "npx.cmd" : "npx");
  const text = nodeShimScript(host.execPath ?? process.execPath, join(dir, "clear-run-as-node.cjs"), platform, npx);
  try {
    mkdirSync(dir, { recursive: true });
    if (readIf(shim) !== text) writeFileSync(shim, text, { mode: 0o755 });
  } catch {
    return null;
  }
  return shim;
}

function readIf(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** What Settings and the setup wizard may say about this machine's Node. */
export function nodeRuntimeStatus(host: RuntimeHost = {}): { npm: "bundled" | "system" | "missing" } {
  return { npm: npmLaunch(host)?.source ?? "missing" };
}
