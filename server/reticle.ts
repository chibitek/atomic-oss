// Reticle (shared/addons.ts, "reticle"): installed on demand, never bundled.
//
// Reticle's server is FSL-1.1 licensed, so Atomic ships none of its code.
// When the add-on is first switched on, Atomic installs the official npm
// package at the exact pinned version into its own data folder with `npm ci`
// from the lock file in resources/addons/reticle: every one of its packages is
// pinned by integrity hash, and install scripts are off (none of them has
// one). Atomic then mounts it per bot as an MCP server itself: Reticle's own
// installer and `init` never run, so no CLAUDE.md, AGENTS.md, agent config or
// auto-approval rule is ever written, and its tools go through the normal
// approval flow like any other MCP server's.
//
// Before an install counts as done, Atomic's threat scan reads the package
// that landed (server/threat-scan). A block verdict removes it again unless
// the person chose to install it anyway; any other verdict is kept with the
// install so Settings can show it.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { McpServerAddon } from "../shared/addons.ts";
import type { ThreatScanResult } from "../shared/threat-scan.ts";
import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR, stripWorkspaceCredentialEnv } from "./config.ts";
import { runNpm } from "./engine-install.ts";
import { augmentedPath } from "./env-path.ts";
import { ensureNodeShim, type RuntimeHost } from "./node-runtime.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { threatScanResultSchema, threatWarning } from "./threat-scan/schema.ts";

export const RETICLE_DIR = join(DATA_DIR, "addons", "reticle");
const REGISTRY = "https://registry.npmjs.org/";
const INSTALL_TIMEOUT_MS = 10 * 60_000;

export type ReticleInstall =
  | { state: "not-installed" }
  | { state: "installing" }
  | { state: "installed"; version: string; threatScan?: ThreatScanResult }
  | { state: "failed"; error: string; threatScan?: ThreatScanResult };

const scanRecord = (dir: string) => join(dir, "threat-scan.json");

/** The scan kept with an install, when it found anything. */
function recordedScan(dir: string): ThreatScanResult | undefined {
  try {
    const parsed = threatScanResultSchema.safeParse(JSON.parse(readFileSync(scanRecord(dir), "utf8")));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The pinned package.json and package-lock.json Atomic installs from. */
export function reticleTemplateDir(env: NodeJS.ProcessEnv = process.env, serverRoot: string = SERVER_ROOT): string | null {
  const candidates = [
    env.OMB_RESOURCES_PATH ? join(env.OMB_RESOURCES_PATH, "addons", "reticle") : null,
    join(serverRoot, "..", "addons", "reticle"),
    join(serverRoot, "..", "resources", "addons", "reticle"),
  ];
  return candidates.find((dir): dir is string => Boolean(dir) && existsSync(join(dir!, "package-lock.json"))) ?? null;
}

/** Refuse a lock file that does not pin the package and version the
 * registry row names, with the integrity recorded there. */
export function checkReticleLock(addon: McpServerAddon, lockText: string): void {
  const lock = JSON.parse(lockText) as { packages?: Record<string, { version?: string; integrity?: string; hasInstallScript?: boolean; resolved?: string }> };
  const entry = lock.packages?.[`node_modules/${addon.npmPackage}`];
  if (entry?.version !== addon.version || entry.integrity !== addon.npmIntegrity) {
    throw new Error(`The Reticle lock file does not pin ${addon.npmPackage}@${addon.version} with the reviewed integrity.`);
  }
  for (const [name, pkg] of Object.entries(lock.packages ?? {})) {
    if (!name) continue;
    if (!pkg.integrity || !pkg.resolved?.startsWith(REGISTRY)) throw new Error(`The Reticle lock file has an unpinned package: ${name}.`);
    if (pkg.hasInstallScript) throw new Error(`The Reticle lock file has a package with an install script: ${name}.`);
  }
}

const packageDir = (addon: McpServerAddon, dir: string) => join(dir, "node_modules", ...addon.npmPackage.split("/"));

/** The installed version, or null when nothing (or something else) is there. */
export function installedReticleVersion(addon: McpServerAddon, dir: string = RETICLE_DIR): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(packageDir(addon, dir), "package.json"), "utf8")) as { name?: string; version?: string };
    return pkg.name === addon.npmPackage && typeof pkg.version === "string" ? pkg.version : null;
  } catch {
    return null;
  }
}

let current: ReticleInstall | null = null;
let running: Promise<ReticleInstall> | null = null;

export function reticleInstallState(addon: McpServerAddon, dir: string = RETICLE_DIR): ReticleInstall {
  if (current?.state === "installing" || current?.state === "failed") return current;
  const version = installedReticleVersion(addon, dir);
  if (version !== addon.version) return { state: "not-installed" };
  const threatScan = recordedScan(dir);
  return threatScan ? { state: "installed", version, threatScan } : { state: "installed", version };
}

/** Install the pinned Reticle into `dir`. Concurrent calls share one run;
 * an install that is already in place is left alone. */
export function installReticle(
  addon: McpServerAddon,
  options: {
    dir?: string;
    templateDir?: string | null;
    npm?: typeof runNpm;
    /** Atomic's threat scan of the installed package; null when it is off. */
    scan?: (packageDir: string) => ThreatScanResult | null;
    /** The person chose to install it despite a block verdict. */
    overrideThreatScan?: boolean;
  } = {},
): Promise<ReticleInstall> {
  const dir = options.dir ?? RETICLE_DIR;
  if (installedReticleVersion(addon, dir) === addon.version) return Promise.resolve({ state: "installed", version: addon.version });
  if (running) return running;
  current = { state: "installing" };
  const run = (async (): Promise<ReticleInstall> => {
    try {
      const template = options.templateDir === undefined ? reticleTemplateDir() : options.templateDir;
      if (!template) throw new Error("This build of Atomic does not include the Reticle install files.");
      checkReticleLock(addon, readFileSync(join(template, "package-lock.json"), "utf8"));
      rmSync(join(dir, "node_modules"), { recursive: true, force: true });
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      cpSync(join(template, "package.json"), join(dir, "package.json"));
      cpSync(join(template, "package-lock.json"), join(dir, "package-lock.json"));
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        PATH: augmentedPath(),
        NO_COLOR: "1",
        npm_config_update_notifier: "false",
        npm_config_fund: "false",
        npm_config_audit: "false",
      };
      stripWorkspaceCredentialEnv(env as Record<string, string | undefined>);
      const result = await (options.npm ?? runNpm)(
        ["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", "--loglevel=error", `--registry=${REGISTRY}`],
        env,
        dir,
        INSTALL_TIMEOUT_MS,
      );
      if (result.code !== 0) throw new Error(`npm could not install Reticle. ${result.output.trim().split("\n").slice(-3).join(" ")}`.trim());
      const version = installedReticleVersion(addon, dir);
      if (version !== addon.version) throw new Error(`npm installed Reticle ${version ?? "(nothing)"}, not the reviewed ${addon.version}.`);
      rmSync(scanRecord(dir), { force: true });
      const threatScan = options.scan?.(packageDir(addon, dir)) ?? null;
      if (threatScan?.verdict === "block" && !options.overrideThreatScan) {
        rmSync(join(dir, "node_modules"), { recursive: true, force: true });
        current = { state: "failed", error: `Atomic's threat scan blocked Reticle ${version}. ${threatWarning(threatScan)}.`, threatScan };
        return current;
      }
      if (threatScan && threatScan.verdict !== "clean") writeFileAtomic(scanRecord(dir), `${JSON.stringify(threatScan)}\n`, { mode: 0o600 });
      current = threatScan && threatScan.verdict !== "clean" ? { state: "installed", version, threatScan } : { state: "installed", version };
    } catch (error) {
      current = { state: "failed", error: error instanceof Error ? error.message : String(error) };
    }
    return current!;
  })();
  // Cleared once settled, even when the run failed before its first await
  // (a missing template): clearing inside the run would happen before this
  // assignment and leave a settled run in place for every later call.
  running = run;
  void run.finally(() => {
    if (running === run) running = null;
  });
  return run;
}

/** Reticle's environment: its telemetry and feedback off, and its home (the
 * ~/.reticle it keeps state, a telemetry id and an update cache in) inside
 * Atomic's folder. The update cache is written as already checked with no
 * newer version, so Reticle never looks one up or tells a bot to run
 * `reticle update`: Atomic pins the version and updates it after review. */
export function reticleEnv(addon: McpServerAddon, dir: string = RETICLE_DIR): Record<string, string> {
  const home = join(dir, "home");
  const state = join(home, ".reticle");
  mkdirSync(state, { recursive: true, mode: 0o700 });
  writeFileAtomic(join(state, "update-manifest.json"), `${JSON.stringify({
    currentVersion: addon.version,
    latestVersion: addon.version,
    updateAvailable: false,
    lastChecked: "9999-12-31T00:00:00.000Z",
  }, null, 2)}\n`, { mode: 0o600 });
  return {
    RETICLE_TELEMETRY: "0",
    RETICLE_FEEDBACK: "0",
    DO_NOT_TRACK: "1",
    HOME: home,
    RETICLE_STATE_DIR: state,
  };
}

/** The MCP server spec for a bot's turn, or null until the pinned version
 * is installed. Run with this app's own Node, never npx: nothing is
 * resolved or downloaded at launch. */
export function reticleServer(addon: McpServerAddon, dir: string = RETICLE_DIR, host: RuntimeHost = {}): { command: string; args: string[]; env: Record<string, string> } | null {
  if (installedReticleVersion(addon, dir) !== addon.version) return null;
  const bin = join(packageDir(addon, dir), "bin", "reticle.js");
  if (!existsSync(bin)) return null;
  try {
    // The launcher owns Electron's Node-mode flag. Custom MCP environments
    // cannot set it, and leaking it to the engine would affect other apps.
    const electron = host.electron ?? Boolean(process.versions.electron);
    const shim = electron ? ensureNodeShim(host) : null;
    if (electron && !shim) return null;
    const command = shim
      ? join(shim, (host.platform ?? process.platform) === "win32" ? "node.cmd" : "node")
      : host.execPath ?? process.execPath;
    return { command, args: [bin, "mcp"], env: reticleEnv(addon, dir) };
  } catch {
    return null;
  }
}

/** What a bot is told when Reticle is mounted for its turn. */
export function reticleInstructions(serverName: string): string {
  return [
    `Reticle is connected as the MCP server "${serverName}". Use it to check that a web app (Vite, Next, React, Nuxt, Astro, Django or Streamlit front ends) or an Electron or Tauri app you changed really works: it runs the app and reports what happened inside (network, console, state) with a verdict.`,
    "It does not cover native macOS or iOS apps (Swift, SwiftUI, UIKit).",
    "Atomic set it up for you. Do not run reticle init, reticle setup, reticle update, reticle login or its install script, and do not add Reticle to CLAUDE.md, AGENTS.md or any agent settings.",
  ].join("\n");
}
