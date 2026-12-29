#!/usr/bin/env node
// Atomic's Impeccable runner (shared/addons.ts, "impeccable").
//
// Impeccable (github.com/pbakaus/impeccable, Apache-2.0) is a design-slop
// checker. Atomic is not on its supported-harness list, so Atomic uses only
// its standalone, rule-based `detect` command (no model, no API key) and
// nothing else. This script is the one way a bot runs it:
//
// - Pinned: impeccable 4.13.20 and its 0.1.55 engine packages, installed with
//   `npm ci --ignore-scripts` from the integrity-pinned lock file beside this
//   script (`../runner`), into Atomic's own data folder. Never `npm -g`, never
//   on PATH, never `npx`, never `~/.impeccable`, and nothing is written into
//   the project being scanned.
// - The engine binary comes from the npm package only. The upstream shim's
//   fallback download into `~/.impeccable/bin` is never reached, because the
//   binary is run directly.
// - Usage data off three ways: DO_NOT_TRACK=1, IMPECCABLE_NO_TELEMETRY=1 and
//   `"telemetry": false` in the runner's own config, checked with
//   `telemetry status` before every scan. Update checks off too.
// - The child environment is built from an allowlist, so no OpenAI,
//   Anthropic or other credential reaches it.
// - Only `detect` runs. `install` (which writes agent hook files), live mode,
//   `hooks`, `update` and `link` are refused, as are URLs that are not on
//   this computer.
// - macOS: the engine is not code-signed. If macOS blocks it, this script
//   stops and says so. It never removes a quarantine flag or changes
//   Gatekeeper settings.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const PINNED = Object.freeze({
  name: "impeccable",
  version: "4.13.20",
  integrity: "sha512-HJ/IN6eqQUlLemDCgxU4wMXxqrF5v5QEd1MEA1gh5NdZapQLoQM0m76gyKcIOs4sM/kUbmi3CmEH72r06m0upA==",
  engineVersion: "0.1.55",
});

const REGISTRY = "https://registry.npmjs.org/";
const HERE = dirname(fileURLToPath(import.meta.url));
export const RUNNER_TEMPLATE = join(HERE, "..", "runner");

/** Flags `detect` may take. Value flags take the next argument or `=value`. */
const BARE_FLAGS = new Set(["--json", "--quiet", "--no-config", "--no-inline-ignores", "--no-design-system", "--no-advisory", "--help"]);
const VALUE_FLAGS = new Set(["--scope", "--viewport"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Environment names the child may see. Everything else, credentials
 * included, is dropped. */
const ENV_ALLOW = ["PATH", "LANG", "LC_ALL", "TERM", "SYSTEMROOT", "TMPDIR", "TEMP", "TMP"];

export class RunnerError extends Error {
  constructor(message, code = 2) {
    super(message);
    this.exitCode = code;
  }
}

/** Refuse a lock file that does not pin impeccable 4.13.20 with the reviewed
 * integrity, or that has any unpinned package or install script. */
export function checkLock(lockText) {
  const lock = JSON.parse(lockText);
  const packages = lock.packages ?? {};
  const top = packages["node_modules/impeccable"];
  if (top?.version !== PINNED.version || top.integrity !== PINNED.integrity) {
    throw new RunnerError(`The Impeccable lock file does not pin impeccable@${PINNED.version} with the reviewed integrity.`);
  }
  for (const [name, pkg] of Object.entries(packages)) {
    if (!name) continue;
    if (!pkg.integrity || !String(pkg.resolved ?? "").startsWith(REGISTRY)) throw new RunnerError(`The Impeccable lock file has an unpinned package: ${name}.`);
    if (pkg.hasInstallScript) throw new RunnerError(`The Impeccable lock file has a package with an install script: ${name}.`);
    if (name.startsWith("node_modules/@impeccable/cli-") && pkg.version !== PINNED.engineVersion) {
      throw new RunnerError(`The Impeccable lock file pins ${name} at ${pkg.version}, not ${PINNED.engineVersion}.`);
    }
  }
}

function isLocalUrl(text) {
  let url;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && LOCAL_HOSTS.has(url.hostname);
}

/** The `detect` arguments to pass on, or a RunnerError. The first argument
 * may be `detect`; any other subcommand is refused. */
export function checkArgs(argv) {
  const args = [...argv];
  if (args[0] === "detect") args.shift();
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg.startsWith("--")) {
      const [flag, inline] = arg.split(/=(.*)/s, 2);
      if (BARE_FLAGS.has(flag) && inline === undefined) {
        out.push(arg);
        continue;
      }
      if (VALUE_FLAGS.has(flag)) {
        if (inline !== undefined) {
          out.push(arg);
          continue;
        }
        const value = args[i + 1];
        if (value === undefined || value.startsWith("--")) throw new RunnerError(`${flag} needs a value.`);
        out.push(flag, value);
        i++;
        continue;
      }
      throw new RunnerError(`Atomic's Impeccable runner does not allow ${flag}. Only detect and its read-only flags run.`);
    }
    if (out.length === 0 && i === 0 && ["install", "live", "hooks", "update", "link", "check", "telemetry", "ignores", "skills", "help"].includes(arg)) {
      throw new RunnerError(`Atomic's Impeccable runner only runs detect. "${arg}" is not allowed (no hook files, no live mode, no updates).`);
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(arg) && !isLocalUrl(arg)) {
      throw new RunnerError(`Only pages on this computer (localhost) can be scanned by URL: ${arg}`);
    }
    out.push(arg);
  }
  return out;
}

/** Where the pinned install lives: inside Atomic's data folder, never a
 * global or PATH location. ATOMIC_IMPECCABLE_DIR overrides it. */
export function installDir(env = process.env) {
  if (env.ATOMIC_IMPECCABLE_DIR) return resolve(env.ATOMIC_IMPECCABLE_DIR);
  const data = env.OMB_DATA_DIR || join(homedir(), ".atomic-app");
  return join(data, "addons", "impeccable", PINNED.version);
}

/** The child environment: an allowlist plus the opt-outs, with HOME and
 * IMPECCABLE_HOME inside the install folder. */
export function scrubbedEnv(source, dir) {
  const env = {};
  for (const key of ENV_ALLOW) if (source[key] !== undefined) env[key] = source[key];
  const home = join(dir, "home");
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    IMPECCABLE_HOME: join(home, ".impeccable"),
    DO_NOT_TRACK: "1",
    IMPECCABLE_NO_TELEMETRY: "1",
    IMPECCABLE_NO_UPDATE_CHECK: "1",
    npm_config_cache: join(dir, "npm-cache"),
    npm_config_update_notifier: "false",
  };
}

export function enginePath(dir, platform = process.platform, arch = process.arch) {
  const os = { darwin: "darwin", linux: "linux", win32: "windows" }[platform];
  const cpu = { arm64: "arm64", x64: "x64" }[arch];
  if (!os || !cpu) return null;
  return join(dir, "node_modules", "@impeccable", `cli-${os}-${cpu}`, "bin", os === "windows" ? "impeccable.exe" : "impeccable");
}

/** What a failed spawn means. On macOS a blocked unsigned binary shows up as
 * a permission error or a SIGKILL; Atomic stops there instead of working
 * around Gatekeeper. */
export function spawnFailure(result, platform = process.platform) {
  const blocked = platform === "darwin" && (result.signal === "SIGKILL" || ["EACCES", "EPERM"].includes(result.error?.code));
  if (blocked) {
    return "macOS blocked the Impeccable engine (it is not code-signed or notarized). Atomic never works around Gatekeeper. Stop here and tell the person; do not remove its quarantine flag or change security settings.";
  }
  if (result.error) return `Could not run the Impeccable engine: ${result.error.message}`;
  if (result.signal) return `The Impeccable engine stopped on ${result.signal}.`;
  return null;
}

function installedVersion(dir) {
  try {
    return JSON.parse(readFileSync(join(dir, "node_modules", "impeccable", "package.json"), "utf8")).version;
  } catch {
    return null;
  }
}

function ensureInstalled(dir, env) {
  const lockText = readFileSync(join(RUNNER_TEMPLATE, "package-lock.json"), "utf8");
  checkLock(lockText);
  const engine = enginePath(dir);
  if (!engine) throw new RunnerError(`Impeccable has no engine for ${process.platform}-${process.arch}.`);
  if (installedVersion(dir) === PINNED.version && existsSync(engine)) return engine;
  mkdirSync(dir, { recursive: true });
  cpSync(join(RUNNER_TEMPLATE, "package.json"), join(dir, "package.json"));
  cpSync(join(RUNNER_TEMPLATE, "package-lock.json"), join(dir, "package-lock.json"));
  process.stderr.write(`Installing impeccable@${PINNED.version} (pinned) into ${dir}\n`);
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  const result = spawnSync(npm, ["ci", "--ignore-scripts", "--omit=dev", "--no-audit", "--no-fund", `--registry=${REGISTRY}`], { cwd: dir, env, stdio: ["ignore", "inherit", "inherit"], shell: process.platform === "win32" });
  if (result.status !== 0) throw new RunnerError(`npm ci for impeccable@${PINNED.version} failed${result.error ? `: ${result.error.message}` : ""}.`, 1);
  if (installedVersion(dir) !== PINNED.version || !existsSync(engine)) throw new RunnerError(`impeccable@${PINNED.version} did not install its engine for this computer.`, 1);
  return engine;
}

/** Usage data off in the runner's own config, then confirmed by the engine. */
function ensureTelemetryOff(engine, env) {
  const configDir = env.IMPECCABLE_HOME;
  mkdirSync(configDir, { recursive: true });
  const configPath = join(configDir, "config.json");
  let config = {};
  try {
    config = JSON.parse(readFileSync(configPath, "utf8"));
  } catch {
    config = {};
  }
  if (config.telemetry !== false) writeFileSync(configPath, `${JSON.stringify({ ...config, telemetry: false }, null, 2)}\n`);
  const status = spawnSync(engine, ["telemetry", "status"], { env, encoding: "utf8" });
  const failure = spawnFailure(status);
  if (failure) throw new RunnerError(failure, 126);
  if (!/telemetry: off/.test(`${status.stdout}${status.stderr}`)) throw new RunnerError("Impeccable did not confirm usage data is off; not scanning.", 1);
}

export function main(argv = process.argv.slice(2), source = process.env) {
  const args = checkArgs(argv);
  const dir = installDir(source);
  const env = scrubbedEnv(source, dir);
  const engine = ensureInstalled(dir, env);
  ensureTelemetryOff(engine, env);
  const result = spawnSync(engine, ["detect", ...args], { env: { ...env, IMPECCABLE_SELF: "atomic impeccable" }, stdio: "inherit" });
  const failure = spawnFailure(result);
  if (failure) throw new RunnerError(failure, 126);
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`impeccable (Atomic): ${error.message}\n`);
    process.exitCode = error instanceof RunnerError ? error.exitCode : 1;
  }
}
