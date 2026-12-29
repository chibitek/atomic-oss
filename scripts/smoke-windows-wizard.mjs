// Windows CI proof that the setup wizard and Settings > AI & accounts work on
// a fresh PC, through the exact HTTP endpoints the UI calls, against the
// packaged server running on the packaged Atomic.exe (Electron as Node), with
// a throwaway profile and a PATH that has no node.exe:
//
//   detection  GET /api/instances answers in time, every time;
//   install    POST /api/setup/jobs {engine-install} for each engine the
//              wizard offers, polled like the wizard polls it, must finish
//              (succeeded, or failed with a reason and the command output)
//              within a limit: never an endless spinner;
//   status     after an install the engine reads installed, and the
//              wizard's engine test answers (not signed in, in time);
//   sign-in    each engine's own sign-in starts and gives a link/code or a
//              plain error in time, then is cancelled;
//   windows    every process the server and the engines' Node scripts start
//              is started hidden (a spawn audit), and no window appears on
//              the desktop while all of this runs (a WinEvent watcher);
//   logs       the setup log the diagnostics export includes is filled.
//
// Windows only. Any failure exits non-zero.
//
//   node scripts/smoke-windows-wizard.mjs --resources <dir> --exec <Atomic.exe> [--only codex,claude]
import { spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "win32") {
  console.error("smoke-windows-wizard runs on Windows only");
  process.exit(2);
}

const argv = process.argv.slice(2);
const value = (flag) => {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
};
const resources = value("--resources") ? resolve(value("--resources")) : null;
const exec = value("--exec") ? resolve(value("--exec")) : null;
const only = value("--only")?.split(",").filter(Boolean) ?? null;
if (!resources || !exec) {
  console.error("usage: node scripts/smoke-windows-wizard.mjs --resources <dir> --exec <Atomic.exe> [--only codex,claude]");
  process.exit(2);
}

// What the wizard connects (src/lib/setup-wizard.ts PLAN_CONNECTIONS) and
// what Settings > AI & accounts lists. `install` is what must happen on a
// fresh Windows PC: "ok" (the app installs it), or "no-installer" (the app
// has no Windows installer for it and must say so, fast, with the
// PowerShell command as the way on).
const ENGINES = [
  { id: "claude", driverKind: "claudeAgent", install: "ok", limitMs: 10 * 60_000, signIn: "auth" },
  { id: "codex", driverKind: "codex", install: "ok", limitMs: 10 * 60_000, signIn: "auth" },
  { id: "antigravity", driverKind: "antigravityAgent", install: "ok", limitMs: 25 * 60_000, signIn: "auth", label: "Gemini (Antigravity)" },
  { id: "opencodeGo", driverKind: "opencodeGo", install: "ok", limitMs: 10 * 60_000 },
  // Vendor installs have a 10-minute runtime budget, plus availability probes.
  { id: "grok", driverKind: "grokAgent", install: "ok", limitMs: 11 * 60_000 },
  { id: "cursor", driverKind: "cursorAgent", install: "ok", limitMs: 11 * 60_000 },
  { id: "kimi", driverKind: "kimiAgent", install: "ok", limitMs: 11 * 60_000 },
  // Off on Windows for now (shared/engine-platforms.ts): not registered there, so not run
  { id: "qwen", driverKind: "qwenAgent", install: "any", limitMs: 10 * 60_000, offOn: ["win32"] },
].filter((engine) => !only || only.includes(engine.id))
  .filter((engine) => {
    if (!engine.offOn?.includes(process.platform)) return true;
    console.log(`skip ${engine.label ?? engine.id}: off on ${process.platform} (shared/engine-platforms.ts)`);
    return false;
  });

// The UI's own budgets: the wizard waits this long for the engine list, the
// engine test and a sign-in start before it would show an error.
const LIST_LIMIT_MS = 60_000;
const TEST_LIMIT_MS = 60_000;
const SIGN_IN_LIMIT_MS = 120_000;

const root = mkdtempSync(join(tmpdir(), "Atomic wizard (x86) "));
const home = join(root, "home");
const data = join(root, "data");
const appData = join(home, "AppData", "Roaming");
const localAppData = join(home, "AppData", "Local");
for (const dir of [home, data, appData, localAppData]) mkdirSync(dir, { recursive: true });
const audit = join(root, "spawn-audit.jsonl");
const windowsLog = join(root, "windows.jsonl");
const serverLog = join(root, "server.log");
const systemRoot = process.env.SystemRoot ?? "C:\\Windows";
// A fresh PC: Windows itself, nothing else. No node.exe, no npm, no git.
const freshPath = [join(systemRoot, "System32"), systemRoot, join(systemRoot, "System32", "WindowsPowerShell", "v1.0"), join(systemRoot, "System32", "Wbem")].join(";");

// An engine CLI that never answers, the way a real one behaves while an
// antivirus holds its brand-new .exe: an npm shim whose Node script starts
// a helper that inherits stdout, then neither ever exits. Installed where a
// person's global npm puts it (%APPDATA%\npm), as Factory's `droid`, which
// is in the default fleet and not otherwise used here. Before 0.1.126 its
// check never finished, and with it the whole engine list: the wizard's
// endless "Checking…".
const npmShims = join(appData, "npm");
mkdirSync(join(npmShims, "node_modules", "fake-droid"), { recursive: true });
writeFileSync(join(npmShims, "droid.cmd"), '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\fake-droid\\cli.js" %*\r\n');
writeFileSync(join(npmShims, "node_modules", "fake-droid", "package.json"), JSON.stringify({ name: "fake-droid", version: "0.0.0", bin: { droid: "cli.js" } }));
writeFileSync(join(npmShims, "node_modules", "fake-droid", "cli.js"), `#!/usr/bin/env node
const { spawn } = require("node:child_process");
spawn(process.execPath, ["-e", "setTimeout(() => {}, 150000)"], { stdio: "inherit", env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } });
setTimeout(() => {}, 150000);
`);

const results = [];
const record = (area, name, ok, detail, ms) => {
  results.push({ area, name, ok, detail: String(detail ?? "").replace(/\s+/g, " ").trim().slice(0, 500), ms });
  console.log(`${ok ? "ok  " : "FAIL"} ${area} ${name}${ms === undefined ? "" : ` (${Math.round(ms / 1000)}s)`}: ${String(detail ?? "").slice(0, 300)}`);
};

// ── spawn audit ─────────────────────────────────────────────────────────
// Preloaded into the server. Every child_process launch in the server is
// written down with the options that decide whether a console window shows.
// The engines' own Node scripts (codex.js, npm) are covered by the same
// OMB_SPAWN_AUDIT log written from Atomic's clear-env preload
// (server/node-runtime.ts CLEAR_ENV_SCRIPT).
const auditPreload = join(root, "spawn-audit.cjs");
writeFileSync(auditPreload, `"use strict";
const fs = require("node:fs");
const cp = require("node:child_process");
const out = process.env.OMB_SPAWN_AUDIT;
const write = (kind, file, args, options) => {
  if (!out) return;
  try {
    const stdio = options && options.stdio;
    fs.appendFileSync(out, JSON.stringify({
      from: "server", pid: process.pid, kind, file: String(file),
      args: Array.isArray(args) ? args.slice(0, 4).map((a) => String(a).slice(0, 160)) : [],
      windowsHide: Boolean(options && options.windowsHide),
      detached: Boolean(options && options.detached),
      stdio: Array.isArray(stdio) ? stdio.map((s) => typeof s === "string" ? s : typeof s) : String(stdio ?? "pipe"),
    }) + "\\n");
  } catch {}
};
const proto = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function (options) {
  write("async", options && options.file, options && options.args && options.args.slice(1), options);
  return proto.call(this, options);
};
for (const name of ["spawnSync", "execFileSync", "execSync"]) {
  const original = cp[name];
  cp[name] = function (file, args, options) {
    const opts = Array.isArray(args) ? options : args;
    write(name, file, Array.isArray(args) ? args : [], opts);
    return original.apply(this, arguments);
  };
}
try { require("node:module").syncBuiltinESMExports(); } catch {}
`);

// ── window watcher ──────────────────────────────────────────────────────
// A WinEvent hook for every top-level window that becomes visible, with the
// process that owns it. A canary (`start`, which always opens a console
// window) proves the watcher can see windows on this runner before its
// silence is believed.
const watcherScript = join(root, "watch-windows.ps1");
writeFileSync(watcherScript, `param([string]$Out)
$ErrorActionPreference = "Stop"
Add-Type -TypeDefinition @"
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
public static class AtomicWindowWatch {
  delegate void WinEventProc(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr mod, WinEventProc proc, uint pid, uint tid, uint flags);
  [DllImport("user32.dll")] static extern int GetMessage(out MSG msg, IntPtr hwnd, uint min, uint max);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int max);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
  static string outPath; static WinEventProc keep;
  static string Esc(string s) { return (s ?? "").Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\""); }
  static void On(IntPtr hook, uint ev, IntPtr hwnd, int idObject, int idChild, uint thread, uint time) {
    if (idObject != 0 || idChild != 0 || hwnd == IntPtr.Zero) return;
    if (GetAncestor(hwnd, 2) != hwnd || !IsWindowVisible(hwnd)) return;
    uint pid; GetWindowThreadProcessId(hwnd, out pid);
    var cls = new StringBuilder(256); GetClassName(hwnd, cls, 256);
    var title = new StringBuilder(256); GetWindowText(hwnd, title, 256);
    string name = "";
    try { name = Process.GetProcessById((int)pid).ProcessName; } catch {}
    File.AppendAllText(outPath, "{\\"pid\\":" + pid + ",\\"process\\":\\"" + Esc(name) + "\\",\\"class\\":\\"" + Esc(cls.ToString()) + "\\",\\"title\\":\\"" + Esc(title.ToString()) + "\\"}\\n");
  }
  public static void Run(string path) {
    outPath = path; keep = On;
    // EVENT_OBJECT_SHOW, out of context, every process
    if (SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, keep, 0, 0, 0) == IntPtr.Zero) { File.AppendAllText(path, "{\\"error\\":\\"hook\\"}\\n"); return; }
    File.AppendAllText(path, "{\\"ready\\":true}\\n");
    MSG msg; while (GetMessage(out msg, IntPtr.Zero, 0, 0) > 0) {}
  }
}
"@
[AtomicWindowWatch]::Run($Out)
`);

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const port = 22000 + Math.floor(Math.random() * 2000);
const base = `http://127.0.0.1:${port}`;

async function call(method, path, body, timeoutMs) {
  const started = Date.now();
  try {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, json, ms: Date.now() - started };
  } catch (error) {
    return { status: 0, json: {}, ms: Date.now() - started, error: error?.name === "TimeoutError" ? `no answer within ${Math.round(timeoutMs / 1000)}s` : String(error?.message ?? error) };
  }
}

async function listInstances(label) {
  const res = await call("GET", "/api/instances", undefined, LIST_LIMIT_MS);
  const ok = res.status === 200 && Array.isArray(res.json.instances);
  record("detect", label, ok, ok ? `${res.json.instances.length} engines listed` : res.error ?? `HTTP ${res.status} ${JSON.stringify(res.json).slice(0, 200)}`, res.ms);
  return ok ? res.json.instances : null;
}

const env = {
  SystemRoot: systemRoot,
  windir: process.env.windir ?? systemRoot,
  ComSpec: process.env.ComSpec ?? join(systemRoot, "System32", "cmd.exe"),
  PATHEXT: process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD",
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  SystemDrive: process.env.SystemDrive ?? "C:",
  ProgramData: process.env.ProgramData,
  ProgramFiles: process.env.ProgramFiles,
  "ProgramFiles(x86)": process.env["ProgramFiles(x86)"],
  NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS,
  PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE,
  OS: process.env.OS,
  USERNAME: process.env.USERNAME,
  USERDOMAIN: process.env.USERDOMAIN,
  COMPUTERNAME: process.env.COMPUTERNAME,
  HOME: home,
  USERPROFILE: home,
  HOMEDRIVE: home.slice(0, 2),
  HOMEPATH: home.slice(2),
  APPDATA: appData,
  LOCALAPPDATA: localAppData,
  PATH: freshPath,
  OMB_DATA_DIR: data,
  OMB_PORT: String(port),
  OMB_RESOURCES_PATH: resources,
  OMB_STATIC_DIR: join(resources, "ui"),
  OMB_SKILLS_DIR: join(resources, "skills"),
  OMB_SPAWN_AUDIT: audit,
  ELECTRON_RUN_AS_NODE: "1",
  CI: "1",
};
for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];

let server = null;
let watcher = null;
let watcherSees = false;
try {
  // Watcher first, then its canary.
  writeFileSync(windowsLog, "");
  watcher = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", watcherScript, "-Out", windowsLog], { stdio: "ignore", windowsHide: true });
  for (let i = 0; i < 60 && !readFileSync(windowsLog, "utf8").includes("ready") && !readFileSync(windowsLog, "utf8").includes("error"); i++) await sleep(500);
  const canaryTitle = `atomic-canary-${process.pid}`;
  spawnSync(env.ComSpec, ["/d", "/c", `start "${canaryTitle}" cmd.exe /d /c "ping -n 3 127.0.0.1 >nul"`], { windowsHide: true, windowsVerbatimArguments: true, stdio: "ignore" });
  await sleep(4_000);
  const canaryLog = readFileSync(windowsLog, "utf8");
  watcherSees = canaryLog.split(/\r?\n/).some((line) => line.includes('"pid"'));
  console.log(`window watcher: ${watcherSees ? "sees new windows on this runner" : "cannot see windows on this runner (spawn audit still applies)"}`);
  console.log(`canary windows:\n${canaryLog.trim() || "(none)"}`);
  writeFileSync(windowsLog, "");

  // The packaged server, as the desktop app runs it: Electron as Node.
  const logFd = openSync(serverLog, "w");
  server = spawn(exec, ["--require", auditPreload, join(resources, "server", "index.js")], { env, stdio: ["ignore", logFd, logFd], windowsHide: true });
  closeSync(logFd);
  let healthy = false;
  for (let i = 0; i < 120 && server.exitCode === null; i++) {
    const res = await call("GET", "/api/health", undefined, 2_000);
    if (res.status === 200) {
      healthy = true;
      break;
    }
    await sleep(1_000);
  }
  record("server", "starts", healthy, healthy ? `answering on ${base}` : `never served /api/health (exit ${server.exitCode})`);
  if (!healthy) throw new Error("server did not start");

  const setup = await call("GET", "/api/setup/machine", undefined, 30_000);
  record("detect", "machine", setup.status === 200, setup.status === 200 ? `npm: ${setup.json.npm}` : setup.error ?? `HTTP ${setup.status}`, setup.ms);
  if (setup.status === 200 && setup.json.npm !== "bundled") record("detect", "bundled npm", false, `expected the bundled npm, got ${setup.json.npm}`);

  let instances = await listInstances("first engine list");
  const stuck = instances?.find((entry) => entry.instanceId === "droid");
  record("detect", "an engine that never answers", Boolean(stuck) && stuck.snapshot.state === "unavailable" && /did not answer|could not check/i.test(stuck.snapshot.reason ?? ""),
    stuck ? `${stuck.snapshot.state}: ${stuck.snapshot.reason ?? ""}` : "droid missing from the list (or the list never came)");
  // Twice more: a slow first probe (antivirus, cold disk) must not make a
  // later list slower or hang.
  instances = (await listInstances("second engine list")) ?? instances;

  for (const engine of ENGINES) {
    const label = engine.label ?? engine.id;
    const instance = instances?.find((entry) => entry.instanceId === engine.id) ?? instances?.find((entry) => entry.driverKind === engine.driverKind && !entry.managed);
    if (!instance) {
      record("install", label, false, "not in the engine list");
      continue;
    }
    console.log(`--- ${label}: ${instance.snapshot.state}${instance.snapshot.reason ? ` (${instance.snapshot.reason})` : ""}; install ${JSON.stringify({ server: instance.install?.server, managed: Boolean(instance.install?.managed), win32: instance.install?.command?.win32 })}`);
    const started = Date.now();
    const start = await call("POST", "/api/setup/jobs", { kind: "engine-install", instanceId: instance.instanceId }, 20_000);
    if (start.status !== 202 || !start.json.job?.id) {
      record("install", label, false, `the install did not start: ${start.error ?? `HTTP ${start.status} ${JSON.stringify(start.json).slice(0, 200)}`}`, start.ms);
      continue;
    }
    let job = start.json.job;
    let lastPhase = "";
    while (job.state === "running" && Date.now() - started < engine.limitMs) {
      await sleep(1_000);
      const poll = await call("GET", `/api/setup/jobs/${job.id}`, undefined, 10_000);
      if (poll.status === 200 && poll.json.job) job = poll.json.job;
      else if (poll.status === 404) {
        job = { state: "lost", reason: "lost" };
        break;
      }
      const phase = `${job.phase ?? ""} ${job.total ? `${Math.round(((job.received ?? 0) / job.total) * 100)}%` : ""}`.trim();
      if (phase && phase !== lastPhase) {
        console.log(`    ${label}: ${phase}`);
        lastPhase = phase;
      }
    }
    const ms = Date.now() - started;
    if (job.state === "running") {
      record("install", label, false, `still "installing" after ${Math.round(engine.limitMs / 60_000)} min with no result: the wizard would spin forever (phase ${job.phase ?? "-"}, detail ${job.detail ?? "-"})`, ms);
      await call("DELETE", `/api/setup/jobs/${job.id}`, undefined, 10_000);
      continue;
    }
    if (job.state === "failed") {
      const readable = typeof job.reason === "string" && job.reason.length > 0 && (job.reason === "no-installer" || Boolean(job.detail?.trim()));
      if (engine.install === "no-installer" && job.reason === "no-installer") {
        record("install", label, true, "no Windows installer: the wizard says so and offers the PowerShell command", ms);
      } else if (engine.id === "cursor" && readable
        && job.detail?.includes("Git for Windows (with Git Bash) is required")
        && job.detail.includes("https://git-scm.com/download/win")) {
        // This fixture intentionally has no Git. Cursor now requires Git Bash;
        // require its actionable prerequisite message, not an arbitrary failure.
        record("install", label, true, "Git Bash prerequisite reported with its installation link on this no-Git PC", ms);
      } else if (engine.install === "any" && readable) {
        record("install", label, true, `not installable here, and says why: ${job.reason}: ${job.detail ?? ""}`, ms);
      } else {
        record("install", label, false, `${readable ? "" : "failed WITHOUT a readable reason: "}${job.reason}: ${job.detail ?? "(no details for Show details)"}`, ms);
      }
      continue;
    }
    if (job.state !== "succeeded") {
      record("install", label, false, `ended ${job.state} (${job.reason ?? "-"})`, ms);
      continue;
    }
    if (engine.install === "no-installer") {
      record("install", label, true, "installed (a Windows installer exists now)", ms);
    } else {
      record("install", label, true, `installed${job.detail ? `: ${job.detail.split("\n").pop()}` : ""}`, ms);
    }

    // The wizard's next look: installed, and its test answers in time.
    const after = await listInstances(`${label} after install`);
    const now = after?.find((entry) => entry.instanceId === instance.instanceId);
    record("status", `${label} installed`, now?.snapshot.state === "available", now ? `${now.snapshot.state}${now.snapshot.reason ? `: ${now.snapshot.reason}` : ""}${now.snapshot.version ? ` (${now.snapshot.version})` : ""}` : "missing from the list");
    const test = await call("POST", "/api/setup/engine-test", { instanceId: instance.instanceId }, TEST_LIMIT_MS);
    record("status", `${label} engine test answers`, test.status === 200 && typeof test.json.ok === "boolean", test.status === 200 ? `ok=${test.json.ok} signedIn=${test.json.signedIn}${test.json.detail ? ` ${test.json.detail}` : ""}` : test.error ?? `HTTP ${test.status}`, test.ms);

    // Sign-in starts and answers with a link or a plain error, in time.
    if (engine.signIn === "auth" && now?.snapshot.state === "available" && now.snapshot.authenticated === false) {
      const auth = await call("POST", `/api/instances/${encodeURIComponent(instance.instanceId)}/auth/start`, {}, SIGN_IN_LIMIT_MS);
      const link = auth.json.auth?.authorizationUrl ?? auth.json.auth?.verificationUri ?? auth.json.auth?.url;
      const readable = typeof auth.json.error === "string" && auth.json.error.trim().length > 0;
      record("sign-in", `${label} starts`, auth.status === 200 ? Boolean(link || auth.json.auth?.phase) : readable,
        auth.status === 200 ? `${auth.json.auth?.phase ?? "-"} ${link ?? ""} ${auth.json.auth?.userCode ? "(code shown)" : ""}` : auth.error ?? `HTTP ${auth.status}: ${auth.json.error ?? "(no message)"}`, auth.ms);
      await call("POST", `/api/instances/${encodeURIComponent(instance.instanceId)}/auth/cancel`, { flowId: auth.json.auth?.flowId ?? "" }, 20_000);
    }
  }

  await listInstances("final engine list");

  // The setup log behind Settings > General > Export diagnostics.
  const log = await call("GET", "/api/setup/log", undefined, 10_000);
  record("logs", "setup log", log.status === 200 && Array.isArray(log.json.entries) && log.json.entries.length > 0,
    log.status === 200 ? `${log.json.entries?.length ?? 0} entries` : log.error ?? `HTTP ${log.status}`);
} catch (error) {
  record("smoke", "run", false, error?.stack ?? String(error));
} finally {
  if (server && server.exitCode === null) {
    spawnSync("taskkill", ["/PID", String(server.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  }
  await sleep(1_000);
  if (watcher && watcher.exitCode === null) spawnSync("taskkill", ["/PID", String(watcher.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });

  // Every launch hidden.
  const launches = existsSync(audit) ? readFileSync(audit, "utf8").split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter(Boolean) : [];
  const shown = launches.filter((entry) => !entry.windowsHide);
  const fromScripts = launches.filter((entry) => entry.from !== "server").length;
  record("windows", "every launch hidden", launches.length > 0 && shown.length === 0,
    shown.length
      ? `${shown.length} of ${launches.length} launches without windowsHide: ${[...new Set(shown.map((entry) => `${entry.from}: ${entry.file.split("\\").pop()} ${entry.args.join(" ")}`.slice(0, 140)))].slice(0, 12).join(" ; ")}`
      : `${launches.length} launches, all hidden (${fromScripts} from engines' Node scripts)`);

  // No window on the desktop.
  const appeared = existsSync(windowsLog) ? readFileSync(windowsLog, "utf8").split(/\r?\n/).filter(Boolean).map((line) => { try { return JSON.parse(line); } catch { return null; } }).filter((entry) => entry && entry.pid !== undefined) : [];
  // Group what appeared: the same flashing helper shows up many times.
  const groups = new Map();
  for (const w of appeared) {
    const key = `${w.process || `pid ${w.pid}`} [${w.class}] "${w.title}"`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  const listed = [...groups.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => `${count}x ${key}`);
  console.log(`windows that appeared during the run (${appeared.length}):\n${listed.join("\n") || "(none)"}`);
  if (watcherSees) {
    record("windows", "no window appeared", appeared.length === 0, appeared.length ? listed.slice(0, 12).join(" ; ") : "none");
  } else {
    console.log("window watcher could not see the canary here; the list above is informational");
  }

  const tail = existsSync(serverLog) ? readFileSync(serverLog, "utf8").split(/\r?\n/).slice(-80).join("\n") : "";
  console.log("--- server log tail ---\n" + tail);
  const table = ["| area | check | result | time | detail |", "|---|---|---|---|---|"];
  for (const r of results) table.push(`| ${r.area} | ${r.name} | ${r.ok ? "ok" : "FAILED"} | ${r.ms === undefined ? "" : `${Math.round(r.ms / 1000)}s`} | ${r.detail.replaceAll("|", "/")} |`);
  console.log(table.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### Setup wizard on Windows\n\n${table.join("\n")}\n`, { flag: "a" });
  for (const r of results.filter((x) => !x.ok)) console.log(`::error::${r.area} ${r.name}: ${r.detail}`);
  if (results.some((r) => !r.ok)) process.exitCode = 1;
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    /* an engine that just exited can hold its folder for a moment */
  }
}
