// Windows CI proof that every engine Atomic installs or launches on Windows
// actually starts, through the same code the app uses:
//
//   npm engines     installed by server/engine-install.ts with the bundled npm,
//                   run by the packaged Atomic.exe as Node, into a prefix whose
//                   path has spaces and parentheses, on a PATH with NO node.exe
//                   (a fresh PC), then started with server/spawn-command.ts.
//   vendor engines  installed with the driver's own Windows one-liner in
//                   PowerShell, then found in the install folders the app
//                   scans (server/env-path.ts) and started the same way.
//   detection       ollama, tailscale, git, gh and podman on a PATH without
//                   them must read "not installed" (ENOENT), never crash.
//
// Every engine runs its cheapest offline command (`--version`). Any failure
// exits non-zero, except a vendor whose download server cannot be reached,
// which is reported as skipped. Windows only.
//
//   node scripts/smoke-windows-engines.mjs --resources <dir> --exec <Atomic.exe> [--npm] [--vendor] [--detect]
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "win32") {
  console.error("smoke-windows-engines runs on Windows only");
  process.exit(2);
}

const argv = process.argv.slice(2);
const value = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};
const resources = value("--resources");
const exec = value("--exec") ? resolve(value("--exec")) : null;
const all = !argv.includes("--npm") && !argv.includes("--vendor") && !argv.includes("--detect");
const want = (flag) => all || argv.includes(flag);
if ((want("--npm") || want("--vendor")) && (!resources || !exec)) {
  console.error("usage: node scripts/smoke-windows-engines.mjs --resources <dir> --exec <Atomic.exe> [--npm] [--vendor] [--detect]");
  process.exit(2);
}

// A data folder like a real profile's, with the characters that break naive
// quoting: spaces and parentheses.
const data = mkdtempSync(join(tmpdir(), "Atomic smoke (x86) "));
process.env.OMB_DATA_DIR = data;
process.env.OMB_RESOURCES_PATH = resources ? resolve(resources) : "";

const { failureOutput } = await import("../server/procs.ts");
const { planSpawn, planOptions, systemSpawnHost } = await import("../server/spawn-command.ts");
const { windowsInstallDirs } = await import("../server/env-path.ts");
const { ensureNodeShim, nodeShimDir } = await import("../server/node-runtime.ts");
const { ensureBundledNpm } = await import("../server/bundled-npm.ts");
const { enginesBinDir, installNpmEngine, npmPackageOf } = await import("../server/engine-install.ts");
const { BUILT_IN_DRIVERS } = await import("../server/drivers/builtIn.ts");

// Which executable each engine's driver starts. Every driver with a Windows
// install command must be listed: a new one fails this check until it is.
const CLI = {
  claudeAgent: "claude",
  codex: "codex",
  opencodeGo: "opencode",
  piAgent: "pi",
  minimax: "mmx",
  grokAgent: "grok",
  cursorAgent: "cursor-agent",
  kimiAgent: "kimi",
  qwenAgent: "qwen", // off on Windows for now (shared/engine-platforms.ts), so not run there
  droidAgent: "droid",
  hermesAgent: "hermes",
  museCode: "muse",
};
// Engines that have no Windows one-liner but are npm packages the app can
// run anyway when a person installs them: started here too.
const EXTRA_NPM = [{ driverKind: "geminiAgent", pkg: "@google/gemini-cli", cli: "gemini" }];

const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
const systemDirs = [join(systemRoot, "System32"), systemRoot, join(systemRoot, "System32", "WindowsPowerShell", "v1.0")];
const results = [];

function describePlan(plan) {
  if (plan.windowsVerbatimArguments) return "cmd.exe (escaped)";
  if (plan.env?.ELECTRON_RUN_AS_NODE) return "Atomic.exe as Node";
  if (/node\.exe$/i.test(plan.command)) return "node.exe";
  return "direct .exe";
}

/** Start `cli --version` exactly as the app would, with this PATH. */
function start(driverKind, cli, path, electron) {
  const env = { ...process.env, PATH: path, NO_COLOR: "1" };
  delete env.Path;
  const host = systemSpawnHost({ env, path, electron, execPath: electron ? exec : process.execPath });
  let plan;
  try {
    plan = planSpawn(cli, ["--version"], host);
    if (plan.command === cli) throw Object.assign(new Error(`${cli} was not found on PATH`), { code: "ENOENT" });
    const out = execFileSync(plan.command, plan.args, {
      ...planOptions(plan, env),
      encoding: "utf8",
      timeout: 120_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const version = out.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
    results.push({ driverKind, cli, ok: true, via: describePlan(plan), detail: version.slice(0, 80), file: plan.command });
  } catch (error) {
    const detail = [error.code, failureOutput(String(error.stderr || error.message))].filter(Boolean).join(" | ");
    results.push({ driverKind, cli, ok: false, via: plan ? describePlan(plan) : "-", detail, file: plan?.command ?? "-" });
  }
}

const installCommands = Object.fromEntries(
  BUILT_IN_DRIVERS.filter((d) => d.install?.command?.win32).map((d) => [d.driverKind, d.install.command.win32]),
);
for (const kind of Object.keys(installCommands)) {
  if (kind === "openai-compat") continue; // an API key, not a program
  if (!CLI[kind]) {
    console.error(`::error::${kind} has a Windows install command but no entry in smoke-windows-engines.mjs`);
    process.exitCode = 1;
  }
}

try {
  if (want("--npm")) {
    const npmCli = ensureBundledNpm({ resourcesPath: resolve(resources), baseDir: data });
    if (!npmCli) throw new Error(`no bundled npm in ${resources}`);
    // The app writes node.cmd -> Atomic.exe at the END of the engines' PATH.
    ensureNodeShim({ electron: true, execPath: exec, platform: "win32", baseDir: data });
    const npm = { command: exec, args: [npmCli], env: { ELECTRON_RUN_AS_NODE: "1" }, source: "bundled" };
    // A fresh PC: the engines' prefix, Atomic's node shim, Windows. No node.exe.
    const path = [enginesBinDir(data, "win32"), nodeShimDir(data), ...systemDirs].join(";");
    const npmEngines = [
      ...Object.entries(installCommands)
        .map(([driverKind]) => ({ driverKind, pkg: npmPackageOf(BUILT_IN_DRIVERS.find((d) => d.driverKind === driverKind).install), cli: CLI[driverKind] }))
        .filter((e) => e.pkg),
      ...EXTRA_NPM,
    ];
    for (const engine of npmEngines) {
      console.log(`--- npm install ${engine.pkg} (bundled npm on ${exec})`);
      try {
        await installNpmEngine(engine.pkg, { baseDir: data, npm, path, cli: engine.cli, timeoutMs: 10 * 60_000 });
      } catch (error) {
        results.push({ driverKind: engine.driverKind, cli: engine.cli, ok: false, via: "npm install", detail: String(error.message ?? error).replace(/\s+/g, " ").slice(0, 400), file: "-" });
        continue;
      }
      start(engine.driverKind, engine.cli, path, true);
    }
  }

  if (want("--vendor")) {
    // The folders the app scans for CLIs installed while it runs.
    // Cursor's private worker requires Git Bash. This launch check includes
    // that installed prerequisite; the wizard smoke separately tests no Git.
    const gitBin = join(process.env.ProgramFiles ?? "C:\\Program Files", "Git", "bin");
    const path = [...windowsInstallDirs(), ...(existsSync(join(gitBin, "bash.exe")) ? [gitBin] : []), ...systemDirs].join(";");
    for (const [driverKind, command] of Object.entries(installCommands)) {
      if (!command.startsWith("irm ") && !command.startsWith("iex ")) continue;
      console.log(`--- ${command}`);
      // A vendor's own download server being down is not an Atomic bug (the
      // app reports it as "not installable here"), so it must not block a
      // release. Probe the installer URL first; real install failures still fail.
      const url = command.match(/https?:\/\/[^\s'")]+/)?.[0];
      const reach = url && (await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(30_000) }).then(() => null, (error) => error.cause?.code ?? error.name));
      if (reach) {
        console.log(`skipped: ${url} unreachable (${reach})`);
        results.push({ driverKind, cli: CLI[driverKind], ok: true, via: "skipped", detail: `vendor download unreachable (${reach})`, file: "-" });
        continue;
      }
      // Output goes to a file, not a pipe: an installer that leaves a helper
      // running (Hermes builds with background tools) would otherwise hold
      // the pipe open and look hung after it has finished.
      const log = join(data, `${driverKind}-install.log`);
      const fd = openSync(log, "w");
      const started = Date.now();
      const run = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command], {
        stdio: ["ignore", fd, fd],
        timeout: 25 * 60_000,
        windowsHide: true,
        env: { ...process.env, CI: "1" },
      });
      closeSync(fd);
      const output = readFileSync(log, "utf8");
      console.log(`exit ${run.status} after ${Math.round((Date.now() - started) / 1000)}s`);
      process.stdout.write(output.split(/\r?\n/).slice(-15).join("\n") + "\n");
      if (run.status !== 0) {
        results.push({ driverKind, cli: CLI[driverKind], ok: false, via: "vendor installer", detail: `exit ${run.status}${run.error ? ` (${run.error.code})` : ""}: ${output.replace(/\s+/g, " ").slice(-400)}`, file: "-" });
        continue;
      }
      start(driverKind, CLI[driverKind], path, true);
    }
  }

  if (want("--detect")) {
    // Missing tools must read "not installed": spawn's own ENOENT.
    const { execFileCommandAsync } = await import("../server/procs.ts");
    const empty = join(data, "empty-path");
    mkdirSync(empty, { recursive: true });
    for (const tool of ["ollama", "tailscale", "git", "gh", "podman"]) {
      try {
        const env = { ...process.env, PATH: [empty, ...systemDirs].join(";") };
        delete env.Path; // Windows keeps PATH as "Path": one key, or the child sees both
        await execFileCommandAsync(tool, ["--version"], { env, timeout: 20_000 });
        results.push({ driverKind: "detect", cli: tool, ok: false, via: "-", detail: "ran although it is not on PATH", file: "-" });
      } catch (error) {
        const ok = error.code === "ENOENT";
        results.push({ driverKind: "detect", cli: tool, ok, via: "not installed", detail: ok ? "ENOENT, reported as not installed" : `${error.code}: ${error.message}`, file: "-" });
      }
    }
  }
} finally {
  const table = ["| engine | cli | result | how it starts | detail |", "|---|---|---|---|---|"];
  for (const r of results) table.push(`| ${r.driverKind} | ${r.cli} | ${r.ok ? "starts" : "FAILED"} | ${r.via} | ${String(r.detail).replaceAll("|", "/")} |`);
  console.log(table.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `${table.join("\n")}\n`, { flag: "a" });
  for (const r of results.filter((x) => !x.ok)) console.log(`::error::${r.cli} (${r.driverKind}) did not start: ${r.detail}`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
  try {
    rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* a just-exited engine can hold its folder for a moment */
  }
}
