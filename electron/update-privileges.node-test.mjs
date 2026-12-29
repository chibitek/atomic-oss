import assert from "node:assert/strict";
import test from "node:test";

import {
  appBundlePath,
  defaultRun,
  isApprovalCancelled,
  macUpdatePrivileges,
  ownershipRepairScript,
  repairBundleOwnership,
} from "./update-privileges.mjs";

const EXEC = "/Applications/Atomic.app/Contents/MacOS/Atomic";

// access() that refuses writes to the listed paths, like a root-owned bundle
const denying = (...paths) => (path) => {
  if (paths.includes(path)) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
};

test("finds the .app folder that holds the running executable", () => {
  assert.equal(appBundlePath(EXEC), "/Applications/Atomic.app");
  assert.equal(appBundlePath("/Users/user/My Apps/Atomic.app/Contents/MacOS/Atomic"), "/Users/user/My Apps/Atomic.app");
  assert.equal(appBundlePath("/usr/bin/node"), null);
  assert.equal(appBundlePath(undefined), null);
});

test("a copy the person owns updates without a password", () => {
  assert.deepEqual(macUpdatePrivileges({ execPath: EXEC, platform: "darwin", access: () => {} }), {
    needsAdministrator: false, repairable: false, bundlePath: "/Applications/Atomic.app",
  });
});

test("a PKG install owned by root needs a password, and one approval repairs it", () => {
  const probe = macUpdatePrivileges({ execPath: EXEC, platform: "darwin", access: denying("/Applications/Atomic.app", EXEC) });
  assert.deepEqual(probe, { needsAdministrator: true, repairable: true, bundlePath: "/Applications/Atomic.app" });
});

test("a bundle the person owns but a main executable they cannot write still counts as root-owned", () => {
  const probe = macUpdatePrivileges({ execPath: EXEC, platform: "darwin", access: denying(EXEC) });
  assert.equal(probe.needsAdministrator, true);
  assert.equal(probe.repairable, true);
});

test("a standard user cannot fix it with one approval: only an administrator can update there", () => {
  const probe = macUpdatePrivileges({ execPath: EXEC, platform: "darwin", access: denying("/Applications", "/Applications/Atomic.app", EXEC) });
  assert.deepEqual(probe, { needsAdministrator: true, repairable: false, bundlePath: "/Applications/Atomic.app" });
});

test("other systems and development builds never ask", () => {
  for (const platform of ["win32", "linux"]) {
    assert.equal(macUpdatePrivileges({ execPath: EXEC, platform, access: denying("/Applications/Atomic.app") }).needsAdministrator, false);
  }
  assert.equal(macUpdatePrivileges({ execPath: "/usr/local/bin/electron", platform: "darwin", access: denying("/usr/local/bin") }).needsAdministrator, false);
});

test("the repair hands the bundle to this account through the system prompt, quoting nothing risky", () => {
  const script = ownershipRepairScript("/Applications/Atomic.app", 501, 20);
  assert.equal(
    script,
    `do shell script "/usr/sbin/chown -R -h 501:20 '/Applications/Atomic.app'" with prompt "Atomic needs a one-time approval so it can update itself." with administrator privileges`,
  );
});

test("the repair refuses paths that could end the quoted command, and accounts that are not real people", () => {
  for (const bad of ["/Applications/Atomic.app'; rm -rf ~ #.app", "/Applications/A\"B.app", "/Applications/$(id).app", "/Applications/../etc.app", "/tmp/x`y`.app", "/Applications/Atomic", "relative/Atomic.app", "/.app", "", undefined]) {
    assert.throws(() => ownershipRepairScript(bad, 501, 20), /does not handle/, String(bad));
  }
  assert.throws(() => ownershipRepairScript("/Applications/Atomic.app", 0, 20), /cannot own/);
  assert.throws(() => ownershipRepairScript("/Applications/Atomic.app", undefined, 20), /cannot own/);
});

test("repairBundleOwnership runs the prompt once and passes a refusal on", async () => {
  const scripts = [];
  await repairBundleOwnership({ bundlePath: "/Applications/Atomic.app", uid: 501, gid: 20, run: async (script) => { scripts.push(script); } });
  assert.equal(scripts.length, 1);
  assert.match(scripts[0], /chown -R -h 501:20 '\/Applications\/Atomic\.app'/);
  await assert.rejects(
    repairBundleOwnership({ bundlePath: "/Applications/Atomic.app", uid: 501, gid: 20, run: async () => { throw new Error("Approval was cancelled."); } }),
    /cancelled/,
  );
});

// osascript stand-in: calls back the way child_process.execFile does
const fakeExec = (error, stderr = "") => (_file, _args, _options, done) => done(error, "", stderr);

test("a cancelled password dialog is a refusal, not a failure", async () => {
  for (const stderr of ["0:46: execution error: User canceled. (-128)", "execution error: User cancelled."]) {
    const failure = await defaultRun("script", fakeExec(Object.assign(new Error("exit 1"), { code: 1 }), stderr)).catch((e) => e);
    assert.equal(isApprovalCancelled(failure), true, stderr);
    assert.equal(failure.message, "Approval was cancelled.");
  }
});

test("any other osascript failure keeps what macOS said, for the log, and is not a refusal", async () => {
  const stderr = "0:96: execution error: chown: /Applications/Atomic.app: Operation not permitted\n (1)\n";
  const failure = await defaultRun("script", fakeExec(Object.assign(new Error("Command failed"), { code: 1 }), stderr)).catch((e) => e);
  assert.equal(isApprovalCancelled(failure), false);
  assert.equal(failure.message, "The administrator approval did not go through.");
  assert.equal(failure.detail, "0:96: execution error: chown: /Applications/Atomic.app: Operation not permitted (1)");
  assert.equal(failure.exitCode, 1);
});

test("a failure with no stderr still says something: a stopped osascript, or the error itself", async () => {
  const timedOut = await defaultRun("script", fakeExec(Object.assign(new Error("timed out"), { killed: true, code: null }))).catch((e) => e);
  assert.match(timedOut.detail, /stopped after waiting too long/);
  assert.equal(timedOut.exitCode, null);
  assert.equal(isApprovalCancelled(timedOut), false);
  const plain = await defaultRun("script", fakeExec(new Error("spawn osascript ENOENT"))).catch((e) => e);
  assert.equal(plain.detail, "spawn osascript ENOENT");
});

test("a long stderr is cut so one failure stays one log line", async () => {
  const failure = await defaultRun("script", fakeExec(new Error("x"), "e".repeat(5000))).catch((e) => e);
  assert.equal(failure.detail.length, 600);
});

test("an approved prompt resolves, and the script it runs is the ownership change", async () => {
  let seen;
  await defaultRun("the script", (file, args, options, done) => { seen = { file, args, options }; done(null, "", ""); });
  assert.equal(seen.file, "/usr/bin/osascript");
  assert.deepEqual(seen.args, ["-e", "the script"]);
  assert.equal(seen.options.timeout, 5 * 60 * 1000);
});

test("repairBundleOwnership passes the failure detail through untouched", async () => {
  const failure = Object.assign(new Error("The administrator approval did not go through."), { cancelled: false, detail: "blocked", exitCode: 1 });
  const caught = await repairBundleOwnership({ bundlePath: "/Applications/Atomic.app", uid: 501, gid: 20, run: async () => { throw failure; } }).catch((e) => e);
  assert.equal(caught, failure);
  assert.equal(caught.detail, "blocked");
});
