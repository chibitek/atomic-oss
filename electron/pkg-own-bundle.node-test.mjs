import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { userInfo, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { parse } from "yaml";

// The PKG leaves /Applications/Atomic.app owned by root, and then the macOS
// updater opens a password dialog nobody answers (electron/update-privileges.mjs).
// build/pkg-scripts/own-bundle, run from postinstall, hands the bundle to the
// signed-in person. These tests run it as an ordinary user with a recording
// stand-in for chown, so nothing changes ownership.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const scripts = path.resolve(__dirname, "..", "build", "pkg-scripts");
const helper = path.join(scripts, "own-bundle");
const me = userInfo().username;

function sandbox(run) {
  const tmp = mkdtempSync(path.join(tmpdir(), "atomic-own-bundle-"));
  try {
    const app = path.join(tmp, "Atomic.app");
    mkdirSync(path.join(app, "Contents", "MacOS"), { recursive: true });
    const log = path.join(tmp, "chown.log");
    const chown = path.join(tmp, "fake-chown");
    writeFileSync(chown, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\n`);
    chmodSync(chown, 0o755);
    const calls = () => (existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").filter(Boolean) : []);
    return run({ tmp, app, chown, calls });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

const own = (args) => spawnSync("/bin/sh", [helper, ...args], { encoding: "utf8" });

test("hands the whole bundle, recursively and without following links, to the signed-in user by numeric id", () => {
  sandbox(({ app, chown, calls }) => {
    const result = own([app, me, chown]);
    assert.equal(result.status, 0, result.stderr);
    const uid = spawnSync("id", ["-u", me], { encoding: "utf8" }).stdout.trim();
    const gid = spawnSync("id", ["-g", me], { encoding: "utf8" }).stdout.trim();
    assert.deepEqual(calls(), [`-R -h ${uid}:${gid} ${app}`]);
    assert.match(result.stderr, /now belongs to/);
  });
});

test("leaves ownership alone when nobody regular is signed in: root, loginwindow, the setup account, a system account", () => {
  for (const name of ["root", "loginwindow", "_mbsetupuser", "_spotlight"]) {
    sandbox(({ app, chown, calls }) => {
      const result = own([app, name, chown]);
      assert.equal(result.status, 0, name);
      assert.deepEqual(calls(), [], name);
      assert.match(result.stderr, /stays owned by root/, name);
    });
  }
});

test("leaves ownership alone for an account it cannot look up, and never runs a name as a command", () => {
  sandbox(({ tmp, app, chown, calls }) => {
    for (const name of ["no-such-user-atomic", "a; touch " + path.join(tmp, "pwned"), "$(touch " + path.join(tmp, "pwned") + ")"]) {
      const result = own([app, name, chown]);
      assert.equal(result.status, 0, name);
      assert.deepEqual(calls(), [], name);
    }
    assert.equal(existsSync(path.join(tmp, "pwned")), false);
  });
});

test("never follows a link or touches an app that is not there", () => {
  sandbox(({ tmp, app, chown, calls }) => {
    const link = path.join(tmp, "Linked.app");
    symlinkSync(app, link);
    assert.equal(own([link, me, chown]).status, 0);
    assert.equal(own([path.join(tmp, "Missing.app"), me, chown]).status, 0);
    assert.equal(own(["", me, chown]).status, 0);
    assert.deepEqual(calls(), []);
  });
});

test("a failed ownership change never fails the install", () => {
  sandbox(({ app, tmp }) => {
    const failing = path.join(tmp, "failing-chown");
    writeFileSync(failing, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const result = own([app, me, failing]);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /stays owned by root/);
  });
});

test("without a named user it asks the login session, not the installer", () => {
  assert.match(readFileSync(helper, "utf8"), /stat -f%Su \/dev\/console/);
});

test("postinstall runs the ownership step first, on the fixed app path, before any early exit", () => {
  const postinstall = readFileSync(path.join(scripts, "postinstall"), "utf8");
  const step = postinstall.indexOf('own-bundle" "$APP"');
  assert.ok(step > 0, "postinstall must call own-bundle");
  assert.ok(postinstall.indexOf('APP="/Applications/Atomic.app"') < step);
  const before = postinstall.slice(0, step).split("\n").filter((line) => !line.trim().startsWith("#")).join("\n");
  assert.doesNotMatch(before, /\bexit\b/, "no exit may come before the ownership step");
  assert.match(postinstall, /own-bundle" "\$APP" \|\|/, "a failure of the step must not fail the install");
});

test("both scripts are valid shell, the helper ships beside postinstall, and signing is untouched", () => {
  for (const name of ["postinstall", "own-bundle"]) {
    assert.equal(spawnSync("/bin/sh", ["-n", path.join(scripts, name)]).status, 0, name);
  }
  const config = parse(readFileSync(path.resolve(__dirname, "..", "electron-builder.yml"), "utf8"));
  const dir = path.resolve(__dirname, "..", config.directories.buildResources, config.pkg.scripts);
  assert.equal(dir, scripts);
  assert.ok(existsSync(path.join(dir, "own-bundle")));
  // ownership is not part of a code signature; this change must not touch signing
  assert.doesNotMatch(readFileSync(helper, "utf8"), /codesign|identity|notar/i);
});
