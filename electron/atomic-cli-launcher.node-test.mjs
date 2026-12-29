import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";

import { installLauncher, registerAtomicLauncher, shouldInstallLauncher } from "./atomic-cli-launcher.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function makeFakeResources(tmp) {
  const resources = path.join(tmp, "resources");
  const cliDir = path.join(resources, "atomic-cli");
  return { resources, cliDir };
}

test("preserves existing launcher (never overwrites)", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-launcher-test-"));
  try {
    const { resources, cliDir } = makeFakeResources(tmp);
    mkdirSync(cliDir, { recursive: true });
    const src = path.join(cliDir, "atomic");
    writeFileSync(src, "#!/bin/sh\necho hi\n", { mode: 0o755 });
    const dest = path.join(tmp, ".local", "bin", "atomic");
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, "existing", { mode: 0o755 });
    const decision = shouldInstallLauncher(src, dest);
    assert.equal(decision.install, false);
    assert.equal(decision.reason, "exists");
    const _res = installLauncher({ resourcesPath: resources, platform: "darwin", homedir: tmp, isAppImage: false });
    assert.ok(_res.some(r => r.skipped === "exists"));
    assert.equal(readFileSync(dest, "utf8"), "existing");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("handles paths with spaces", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "Atomic launcher (spaces) "));
  try {
    const resources = path.join(tmp, "My Resources");
    const cliDir = path.join(resources, "atomic-cli");
    mkdirSync(cliDir, { recursive: true });
    const src = path.join(cliDir, "atomic");
    writeFileSync(src, "#!/bin/sh\necho spaced\n", { mode: 0o755 });
    const home = path.join(tmp, "home with space");
    mkdirSync(home, { recursive: true });
    const _res2 = installLauncher({ resourcesPath: resources, platform: "darwin", homedir: home, isAppImage: false });
    const dest = path.join(home, ".local", "bin", "atomic");
    assert.ok(existsSync(dest));
    assert.ok(lstatSync(dest).isSymbolicLink());
    const link = readlinkSync(dest);
    assert.equal(link, src);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("AppImage copies file not symlink (persistent vs transient mount)", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-appimage-"));
  try {
    const { resources, cliDir } = makeFakeResources(tmp);
    mkdirSync(cliDir, { recursive: true });
    const src = path.join(cliDir, "atomic");
    writeFileSync(src, "#!/bin/sh\necho from-appimage\n", { mode: 0o755 });
    const home = path.join(tmp, "home");
    mkdirSync(home, { recursive: true });
    const _res2 = installLauncher({ resourcesPath: resources, platform: "linux", homedir: home, isAppImage: true });
    const dest = path.join(home, ".local", "bin", "atomic");
    assert.ok(existsSync(dest));
    assert.ok(!lstatSync(dest).isSymbolicLink(), "AppImage launcher must be a copy, not symlink to mount");
    assert.equal(readFileSync(dest, "utf8"), "#!/bin/sh\necho from-appimage\n");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("mac DMG symlink is persistent to /Applications path", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-dmg-"));
  try {
    const { resources, cliDir } = makeFakeResources(tmp);
    mkdirSync(cliDir, { recursive: true });
    const src = path.join(cliDir, "atomic");
    writeFileSync(src, "#!/bin/sh\necho dmg\n", { mode: 0o755 });
    const home = path.join(tmp, "home");
    mkdirSync(home, { recursive: true });
    const _res2 = installLauncher({ resourcesPath: resources, platform: "darwin", homedir: home, isAppImage: false });
    const dest = path.join(home, ".local", "bin", "atomic");
    assert.ok(lstatSync(dest).isSymbolicLink());
    const link = readlinkSync(dest);
    assert.equal(link, src);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("refuses symlinked parent (privileged symlink attack)", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-parent-"));
  try {
    const { resources, cliDir } = makeFakeResources(tmp);
    mkdirSync(cliDir, { recursive: true });
    const src = path.join(cliDir, "atomic");
    writeFileSync(src, "#!/bin/sh\necho hi\n", { mode: 0o755 });
    const realHome = path.join(tmp, "realhome");
    mkdirSync(realHome, { recursive: true });
    const homeLink = path.join(tmp, "homelink");
    symlinkSync(realHome, homeLink);
    const _res2 = installLauncher({ resourcesPath: resources, platform: "darwin", homedir: homeLink, isAppImage: false });
    const skipped = _res2.some(r=> r.skipped && r.skipped.includes("parent-unsafe"));
    assert.ok(skipped, "should skip symlinked parent");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("wrapper shell passes args and exit code faithfully", { skip: process.platform === "win32" ? "posix shell" : false }, () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-shell-wrapper-"));
  try {
    const wrapper = path.join(tmp, "atomic");
    const resources = path.join(tmp, "resources");
    const cliDir = path.join(resources, "atomic-cli");
    const engineDir = path.join(resources, "atomic-engine", "python", "bin");
    mkdirSync(engineDir, { recursive: true });
    // fake python
    const fakePython = path.join(engineDir, "python3");
    writeFileSync(fakePython, "#!/bin/sh\nif [ \"$1\" = \"-m\" ] && [ \"$2\" = \"hermes_cli.main\" ]; then shift 2; fi\nprintf \"%s\\n\" \"$@\"\nfor a in \"$@\"; do case \"$a\" in --exit42) exit 42;; esac; done\nexit 0\n", { mode: 0o755 });
    chmodSync(fakePython, 0o755);
    // copy real wrapper
    const realWrapper = path.join(__dirname, "..", "resources", "atomic-cli", "atomic");
    cpSync(realWrapper, wrapper);
    chmodSync(wrapper, 0o755);
    mkdirSync(cliDir, { recursive: true });
    cpSync(realWrapper, path.join(cliDir, "atomic"));
    chmodSync(path.join(cliDir, "atomic"), 0o755);

    let out = execFileSync(path.join(cliDir, "atomic"), ["--version"], { encoding: "utf8" });
    assert.match(out, /--version/);

    const spaced = path.join(tmp, "file with spaces.txt");
    writeFileSync(spaced, "hi");
    out = execFileSync(path.join(cliDir, "atomic"), ["--file", spaced, "arg with spaces"], { encoding: "utf8" });
    assert.match(out, /file with spaces/);
    assert.match(out, /arg with spaces/);

    const result = spawnSync(path.join(cliDir, "atomic"), ["--exit42"], { encoding: "utf8" });
    assert.equal(result.status, 42);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("wrapper shell falls back to the managed engine only when its install marker is there", { skip: process.platform === "win32" ? "posix shell" : false }, () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-managed-"));
  try {
    const cliDir = path.join(tmp, "resources", "atomic-cli");
    mkdirSync(cliDir, { recursive: true });
    const launcher = path.join(cliDir, "atomic");
    cpSync(path.join(__dirname, "..", "resources", "atomic-cli", "atomic"), launcher);
    chmodSync(launcher, 0o755);
    const data = path.join(tmp, "data dir");
    const version = path.join(data, "tools", "atomic-engine", "0.21.4-68432dd");
    const bin = path.join(version, "atomic-engine", "python", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(path.join(bin, "python3"), "#!/bin/sh\nprintf 'managed %s\\n' \"$*\"\n", { mode: 0o755 });
    const env = { PATH: process.env.PATH, HOME: tmp, OMB_DATA_DIR: data };

    const missing = spawnSync(launcher, ["--help"], { encoding: "utf8", env });
    assert.equal(missing.status, 127, "an install without its marker is not complete");
    assert.match(missing.stderr, /Atomic Engine is not installed/);

    writeFileSync(path.join(version, ".atomic-engine-installed"), "sha\n");
    const ok = spawnSync(launcher, ["--help"], { encoding: "utf8", env });
    assert.equal(ok.status, 0);
    assert.equal(ok.stdout, "managed -m hermes_cli.main --help\n");
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("registerAtomicLauncher installs on packaged macOS/Linux only and never throws", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-register-"));
  try {
    const logs = [];
    const log = (line) => logs.push(line);
    assert.deepEqual(registerAtomicLauncher({ isPackaged: false }, log, { platform: "darwin", resourcesPath: tmp }), []);
    assert.deepEqual(registerAtomicLauncher({ isPackaged: true }, log, { platform: "win32", resourcesPath: tmp }), []);
    assert.deepEqual(logs, []);
    const results = registerAtomicLauncher({ isPackaged: true }, log, { platform: "linux", resourcesPath: path.join(tmp, "no resources") });
    assert.ok(results.every((r) => r.skipped === "source-missing" || r.skipped === "exists"));
    assert.ok(logs.every((line) => line.startsWith("atomic launcher: ")));
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

const windowsCli = path.join(__dirname, "..", "resources", "atomic-cli");

test("atomic.cmd is the Windows twin of the launcher: bundled engine, then the marked managed install", () => {
  const cmd = readFileSync(path.join(windowsCli, "atomic.cmd"), "utf8");
  assert.ok(!/(^|[^\r])\n/.test(cmd), "cmd.exe needs CRLF line endings for labels and goto");
  const lines = cmd.split("\r\n");
  const bundled = lines.findIndex((l) => l.includes(String.raw`"%~dp0..\atomic-engine\python\python.exe"`));
  const managed = lines.findIndex((l) => l.includes(String.raw`\tools\atomic-engine\*`));
  assert.ok(bundled > 0 && managed > bundled, "bundled engine is tried before the managed one");
  assert.match(lines[managed], /\.atomic-engine-installed/);
  assert.match(cmd, /if defined OMB_DATA_DIR set "ATOMIC_DATA=%OMB_DATA_DIR%"/);
  assert.match(cmd, /set "ATOMIC_DATA=%USERPROFILE%\\\.atomic-app"/);
  assert.match(cmd, /^"%ATOMIC_PY%" -m hermes_cli\.main %\*$/m);
  assert.match(cmd, /^exit \/b %ERRORLEVEL%$/m);
  assert.match(cmd, /^exit \/b 127$/m);
  assert.match(cmd, /Atomic Engine is not installed\. Open Atomic to install it, or reinstall Atomic\./);
});

test("atomic.cmd passes args and exit code through cmd.exe", { skip: process.platform !== "win32" ? "needs cmd.exe" : false }, () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic cmd "));
  try {
    const cliDir = path.join(tmp, "resources", "atomic-cli");
    const python = path.join(tmp, "resources", "atomic-engine", "python");
    mkdirSync(cliDir, { recursive: true });
    mkdirSync(python, { recursive: true });
    cpSync(path.join(windowsCli, "atomic.cmd"), path.join(cliDir, "atomic.cmd"));
    cpSync(process.execPath, path.join(python, "python.exe"));
    const result = spawnSync("cmd.exe", ["/d", "/c", path.join(cliDir, "atomic.cmd"), "-e", "process.exit(42)"], { encoding: "utf8" });
    assert.equal(result.status, 42);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test("atomic-path.ps1 edits only this user's Path, keeps %VARIABLES% and the value kind", () => {
  const ps1 = readFileSync(path.join(windowsCli, "atomic-path.ps1"), "utf8");
  assert.match(ps1, /\[Microsoft\.Win32\.Registry\]::CurrentUser\.CreateSubKey\('Environment'\)/);
  assert.doesNotMatch(ps1, /LocalMachine|HKLM|SetEnvironmentVariable/);
  assert.match(ps1, /DoNotExpandEnvironmentNames/);
  assert.match(ps1, /\$kind = \$key\.GetValueKind\('Path'\)/);
  assert.match(ps1, /if \(\$present\) \{ return \}/, "-Add never duplicates the entry");
  assert.match(ps1, /if \(-not \$present\) \{ return \}/, "-Remove leaves a PATH without it untouched");
  assert.match(ps1, /-ine \$target/, "-Remove drops only Atomic's folder");
});

const builderConfig = parse(readFileSync(path.join(__dirname, "..", "electron-builder.yml"), "utf8"));

test("each OS ships only its own launcher files", () => {
  const cli = (extra) => extra.find((r) => r.from === "resources/atomic-cli" && r.to === "atomic-cli");
  assert.deepEqual(cli(builderConfig.mac.extraResources).filter, ["atomic"]);
  assert.deepEqual(cli(builderConfig.linux.extraResources).filter, ["atomic"]);
  assert.deepEqual(cli(builderConfig.win.extraResources).filter, ["atomic.cmd", "atomic-path.ps1"]);
});

test("the PKG scripts folder resolves under buildResources and holds the postinstall that links /usr/local/bin/atomic", () => {
  // electron-builder resolves pkg.scripts against buildResources; a path that does not
  // exist there is skipped silently and the PKG ships with no scripts at all.
  const dir = path.resolve(__dirname, "..", builderConfig.directories.buildResources, builderConfig.pkg.scripts);
  assert.ok(existsSync(dir), `pkg.scripts resolves to ${dir}, which does not exist`);
  for (const name of ["preinstall", "postinstall"]) assert.ok(lstatSync(path.join(dir, name)).isFile(), name);
  const postinstall = readFileSync(path.join(dir, "postinstall"), "utf8");
  assert.match(postinstall, /DST="\/usr\/local\/bin\/atomic"/);
  assert.match(postinstall, /SRC="\$APP\/Contents\/Resources\/atomic-cli\/atomic"/);
});
