// Windows CI proof that installing Atomic always leaves ONE Atomic, and that
// its first launch shows no console windows and installs nothing by itself.
//
// 0.1.125 on a real PC: an older copy installed "Only for me" (per-user,
// %LOCALAPPDATA%\Programs\Atomic) and a newer one "for everyone" (per-machine,
// Program Files\Atomic) lived side by side; electron-builder registers the two
// scopes separately. build/installer.nsh removes the other copy. Every release
// from 0.1.126 on carries it, so the release the Windows rings serve can no
// longer stage that duplicate: installing it per-user as an administrator
// removes the per-machine copy, which is the fix working. The duplicate is
// therefore staged with 0.1.125, the last release without the cleanup, kept
// in the feed as Atomic-0.1.125-win.yml. Here, "ring" is the release beta.yml
// serves (what staff PCs run today):
//
//   A  ring per-user, then this build per-machine (/allusers): Datto RMM
//      installing over a person's own copy
//   B  ring per-machine, then this build /S /allusers: Datto RMM updating
//      its own install
//   C  0.1.125 per-user on top of that (two copies now), then this build
//      silently with no scope flag, as an update runs; the installer keeps
//      one of the two
//   D  ring per-user (as an administrator, so its own cleanup removes the
//      per-machine copy), then this build /S: a per-user self-update
//
// After each: exactly one Atomic in Apps (HKLM 64/32-bit and HKCU uninstall
// entries) and on disk, the person's data folder untouched. Then the
// installed Atomic.exe is started and watched for a minute: no console or
// terminal window, and no engine installed on its own.
//
//   node scripts/smoke-windows-install.mjs --installer release/Atomic-<v>-setup.exe
import { createHash } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { CONSOLE_CLASSES, startWindowWatcher } from "./windows-window-watcher.mjs";
import { publishFeed } from "./release-feed.mjs";
import { SERVER_PORTS, appLogFiles, healthAnswers, launchLogReader, waitForServer } from "./windows-first-launch.mjs";

if (process.platform !== "win32") {
  console.error("smoke-windows-install runs on Windows only");
  process.exit(2);
}
const argv = process.argv.slice(2);
const installer = argv.includes("--installer") ? resolve(argv[argv.indexOf("--installer") + 1]) : null;
if (!installer || !existsSync(installer)) {
  console.error("usage: node scripts/smoke-windows-install.mjs --installer <Atomic-x.y.z-setup.exe>");
  process.exit(2);
}

const results = [];
const record = (name, ok, detail) => {
  results.push({ name, ok, detail: String(detail ?? "").replace(/\s+/g, " ").slice(0, 600) });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${String(detail ?? "").slice(0, 400)}`);
};
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const root = mkdtempSync(join(tmpdir(), "atomic-install-"));
const home = process.env.USERPROFILE;
const programFiles = process.env.ProgramW6432 ?? process.env.ProgramFiles ?? "C:\\Program Files";
const programFilesX86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
const localPrograms = join(process.env.LOCALAPPDATA, "Programs");
// The workflow stamps package.json with the version it builds.
const thisVersion = JSON.parse(readFileSync("package.json", "utf8")).version;

/** Every "Atomic" in Apps & features: the three uninstall roots. */
function installs() {
  const script = `
$roots = @('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
           'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',
           'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*')
$found = foreach ($r in $roots) { Get-ItemProperty -Path $r -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -like 'Atomic*' } | ForEach-Object { [pscustomobject]@{ root = $r.Split(':')[0] + ($(if ($r -like '*WOW6432Node*') { '32' } else { '' })); name = $_.DisplayName; version = $_.DisplayVersion; location = $_.InstallLocation } } }
@($found) | ConvertTo-Json -Compress`;
  const out = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true }).trim();
  if (!out) return [];
  const parsed = JSON.parse(out);
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Atomic.exe on disk in the three places a copy can live. */
function copiesOnDisk() {
  return [join(localPrograms, "Atomic"), join(programFiles, "Atomic"), join(programFilesX86, "Atomic")]
    .filter((dir) => existsSync(join(dir, "Atomic.exe")));
}

function run(exe, args, label) {
  const started = Date.now();
  const result = spawnSync(exe, args, { windowsHide: true, timeout: 10 * 60_000, stdio: "ignore" });
  console.log(`${label}: exit ${result.status} after ${Math.round((Date.now() - started) / 1000)} s`);
  return result.status;
}

function expectOne(label, scope) {
  const entries = installs();
  const disk = copiesOnDisk();
  const desc = `Apps: ${JSON.stringify(entries)}; on disk: ${JSON.stringify(disk)}`;
  // "any": which copy stays is the installer's call; there must be one.
  const location = scope === "machine" ? join(programFiles, "Atomic") : scope === "user" ? join(localPrograms, "Atomic") : null;
  record(
    `${label}: exactly one Atomic, this build`,
    entries.length === 1 && entries[0].version === thisVersion && disk.length === 1 && (!location || disk[0].toLowerCase() === location.toLowerCase()),
    desc,
  );
}

function atomicRunning() {
  const out = spawnSync("tasklist", ["/FI", "IMAGENAME eq Atomic.exe", "/NH", "/FO", "CSV"], { encoding: "utf8", windowsHide: true }).stdout ?? "";
  return /"Atomic\.exe"/i.test(out);
}

/** What a failed first launch leaves to diagnose it: this launch's server.log
 * (the app timestamps each line), any desktop crash records, which of the
 * app's ports answer, and the Atomic processes still running. */
function printStartupTimeline(serverLog, launchedAt) {
  console.log(`::group::first launch startup timeline (launched ${new Date(launchedAt).toISOString()})`);
  const existing = serverLog.files.filter((file) => existsSync(file));
  console.log(`log files: ${existing.length ? existing.join(", ") : `none of ${serverLog.files.join(", ")}`}`);
  const lines = serverLog.server().trimEnd().split("\n").filter(Boolean);
  console.log(`server.log, this launch (${lines.length} lines${lines.length > 200 ? ", last 200" : ""}):`);
  console.log(lines.slice(-200).join("\n") || "(nothing written)");
  const crashes = serverLog.crashes().trim();
  if (crashes) console.log(`desktop-crashes.log, this launch:\n${crashes.split("\n").slice(-40).join("\n")}`);
  const processes = spawnSync("tasklist", ["/FI", "IMAGENAME eq Atomic.exe", "/FO", "TABLE"], { encoding: "utf8", windowsHide: true }).stdout?.trim();
  console.log(`Atomic processes:\n${processes || "(none)"}`);
  const listening = spawnSync("netstat", ["-ano", "-p", "TCP"], { encoding: "utf8", windowsHide: true }).stdout ?? "";
  const ours = listening.split("\n").filter((line) => SERVER_PORTS.some((port) => line.includes(`127.0.0.1:${port} `) || line.includes(`0.0.0.0:${port} `)));
  console.log(`listeners on ${SERVER_PORTS.join(", ")}:\n${ours.map((line) => line.trim()).join("\n") || "(none)"}`);
  console.log("::endgroup::");
}

// The person's data, which no install or uninstall may touch.
const dataDir = join(home, ".atomic-app");
mkdirSync(dataDir, { recursive: true });
const marker = join(dataDir, "install-smoke-marker.txt");
writeFileSync(marker, "keep me");

let watcher = null;
try {
  const { url } = publishFeed(readFileSync("electron-builder.yml", "utf8"));
  /** Download the installer a feed yml names and check its SHA-512. */
  async function release(yml) {
    const response = await fetch(`${url}/${yml}`);
    if (!response.ok) throw new Error(`${yml}: HTTP ${response.status}`);
    const feed = parse(await response.text());
    const body = Buffer.from(await (await fetch(`${url}/${feed.path}`)).arrayBuffer());
    if (createHash("sha512").update(body).digest("base64") !== feed.sha512) throw new Error(`${feed.path} failed its SHA-512 check`);
    const file = join(root, feed.path);
    writeFileSync(file, body);
    return { file, version: String(feed.version) };
  }
  // The release staff PCs run (the internal Windows ring), and the last one
  // without build/installer.nsh, which can still leave a second copy.
  const ring = await release("beta.yml");
  const legacy = await release("Atomic-0.1.125-win.yml");
  console.log(`ring release: ${ring.version}; duplicate-maker: ${legacy.version}`);

  // A: ring per-user, this build per-machine.
  run(ring.file, ["/S", "/currentuser"], `install ${ring.version} for the current user`);
  record(`A: ${ring.version} installed per-user`, installs().some((entry) => entry.root === "HKCU"), JSON.stringify(installs()));
  run(installer, ["/S", "/allusers"], "install this build for everyone");
  expectOne("A (per-user, then per-machine)", "machine");

  // B: ring per-machine, then this build per-machine.
  run(ring.file, ["/S", "/allusers"], `install ${ring.version} for everyone`);
  const beforeB = installs();
  record(`B: ${ring.version} installed per-machine`, beforeB.length === 1 && beforeB[0].root === "HKLM" && beforeB[0].version === ring.version, JSON.stringify(beforeB));
  run(installer, ["/S", "/allusers"], "update to this build for everyone");
  expectOne("B (per-machine, then per-machine)", "machine");

  // C: the duplicate as it exists on a PC today, then an update-style run.
  run(legacy.file, ["/S", "/currentuser"], `install ${legacy.version} per-user on top (the duplicate)`);
  // A legacy release that already carries build/installer.nsh's cleanup
  // (0.1.127 and later) removes the other copy itself; one copy is that fix
  // working. Anything else (none, or three) is still a failure.
  const beforeC = installs();
  record(
    beforeC.length === 2 ? "C: two copies before the new installer runs" : "C: the legacy release already keeps one copy",
    beforeC.length === 2 || beforeC.length === 1,
    JSON.stringify(beforeC),
  );
  run(installer, ["/S"], "install this build silently, no scope flag");
  expectOne("C (both scopes, then a silent install)", "any");

  // D: ring per-user replaces whatever is there (its own cleanup), then a
  // per-user update to this build.
  run(ring.file, ["/S", "/currentuser"], `install ${ring.version} for the current user`);
  const beforeD = installs();
  record(`D: ${ring.version} per-user keeps one copy`, beforeD.length === 1 && beforeD[0].root === "HKCU" && beforeD[0].version === ring.version, JSON.stringify(beforeD));
  run(installer, ["/S"], "update to this build silently, no scope flag");
  expectOne("D (per-user, then a silent update)", "user");

  record("the person's data is untouched", existsSync(marker) && readFileSync(marker, "utf8") === "keep me", marker);

  // First launch: no console window, nothing installed by itself.
  const exe = join(copiesOnDisk()[0] ?? join(localPrograms, "Atomic"), "Atomic.exe");
  watcher = await startWindowWatcher(root);
  console.log(`window watcher: ${watcher.sees ? "sees windows" : "cannot see windows on this runner"}`);
  const toolsBefore = existsSync(join(dataDir, "tools")) ? readdirSync(join(dataDir, "tools")) : [];
  const serverLog = launchLogReader(appLogFiles(process.env.APPDATA ?? join(home, "AppData", "Roaming")));
  const launchedAt = Date.now();
  spawn(exe, [], { stdio: "ignore", detached: true }).unref();
  const boot = await waitForServer({ readLog: serverLog.server, health: healthAnswers, running: atomicRunning, launchedAt, sleep });
  const seconds = Math.round((Date.now() - launchedAt) / 1000);
  if (boot.ready) {
    record("first launch: the app's server answers", true, `ready on port ${boot.ready.port} after ${seconds} s (${boot.ready.via})`);
    if (boot.ready.port !== SERVER_PORTS[0]) console.log(`::warning::first launch: the server came up on fallback port ${boot.ready.port}, not ${SERVER_PORTS[0]}`);
  } else {
    record("first launch: the app's server answers", false, `${boot.failure} after ${seconds} s; startup timeline below`);
    printStartupTimeline(serverLog, launchedAt);
  }
  // Background engine checks run at launch; give them time to (not) misbehave.
  await sleep(45_000);
  const shown = watcher.entries();
  const consoles = shown.filter((w) => CONSOLE_CLASSES.has(w.class));
  console.log(`windows shown during first launch:\n${shown.map((w) => `${w.process || w.pid} [${w.class}] "${w.title}"`).join("\n") || "(none)"}`);
  if (watcher.sees) record("first launch: no console or terminal window", consoles.length === 0, consoles.map((w) => `${w.process} [${w.class}]`).join("; ") || "none");
  const toolsAfter = existsSync(join(dataDir, "tools")) ? readdirSync(join(dataDir, "tools")) : [];
  const installed = ["npm", "antigravity-acp", "atomic-engine"].filter((name) => toolsAfter.includes(name) && !toolsBefore.includes(name));
  record("first launch: no engine installed by itself", installed.length === 0, installed.length ? `installed: ${installed.join(", ")}` : `tools: ${JSON.stringify(toolsAfter)}`);
} catch (error) {
  record("run", false, error?.stack ?? String(error));
} finally {
  spawnSync("taskkill", ["/IM", "Atomic.exe", "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  watcher?.stop();
  const table = ["| check | result | detail |", "|---|---|---|", ...results.map((r) => `| ${r.name} | ${r.ok ? "ok" : "FAILED"} | ${r.detail.replaceAll("|", "/")} |`)];
  console.log(table.join("\n"));
  if (process.env.GITHUB_STEP_SUMMARY) writeFileSync(process.env.GITHUB_STEP_SUMMARY, `### Install over an older Atomic\n\n${table.join("\n")}\n`, { flag: "a" });
  for (const r of results.filter((x) => !x.ok)) console.log(`::error::${r.name}: ${r.detail}`);
  if (!results.length || results.some((r) => !r.ok)) process.exitCode = 1;
  try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
}
