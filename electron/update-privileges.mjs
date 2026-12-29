// Why Atomic can fail to update itself on macOS, and the one-time repair.
//
// Squirrel.Mac (the native half of electron-updater) swaps the app bundle with
// the signed-in person's own rights. When that person cannot write the bundle
// or the folder it sits in, Squirrel does not fail: it opens the system's
// administrator-password dialog (Authorization Services) and waits for an
// answer. The usual way to land there is an install that macOS made as root:
// the Atomic PKG (Addigy, MDM, double-click) leaves /Applications/Atomic.app
// owned by root:wheel. On a Mac nobody is sitting at, that dialog waits
// forever, the update never leaves "preparing", and the idle restart that
// follows a finished download (electron/update-busy-gate.mjs) never starts.
//
// Two small pieces fix it, both pure so tests can drive them:
//   - macUpdatePrivileges(): would Squirrel have to ask for a password?
//   - repairBundleOwnership(): hand the bundle to the signed-in person, once,
//     with the system's own administrator prompt, when the person asks for it.
// After the repair every later update runs unattended, exactly like a copy
// that was dragged out of a DMG.
import { accessSync, constants } from "node:fs";
import { execFile } from "node:child_process";
import { dirname } from "node:path";

/** The .app folder that contains this executable, or null when it is not an
 * app bundle (development, Linux, Windows). */
export function appBundlePath(execPath) {
  if (typeof execPath !== "string") return null;
  const end = execPath.indexOf(".app/Contents/MacOS/");
  return end > 0 ? execPath.slice(0, end + ".app".length) : null;
}

/**
 * Can the signed-in person replace this bundle without a password?
 * needsAdministrator: Squirrel would open the password dialog.
 * repairable: one ownership change fixes it, because the folder holding the
 * bundle (/Applications) is already writable by this person. A standard user
 * on a shared Mac is not repairable: only an administrator can update there.
 */
export function macUpdatePrivileges({
  execPath = process.execPath,
  platform = process.platform,
  access = accessSync,
} = {}) {
  const bundlePath = platform === "darwin" ? appBundlePath(execPath) : null;
  if (!bundlePath) return { needsAdministrator: false, repairable: false, bundlePath: null };
  const writable = (path) => {
    try {
      access(path, constants.W_OK);
      return true;
    } catch {
      return false;
    }
  };
  const bundleWritable = writable(bundlePath) && writable(execPath);
  const folderWritable = writable(dirname(bundlePath));
  return {
    needsAdministrator: !bundleWritable || !folderWritable,
    repairable: !bundleWritable && folderWritable,
    bundlePath,
  };
}

// Only plain path characters reach the administrator command line, so nothing
// in an install location can end the quoted string it is placed in.
const SAFE_BUNDLE_PATH = /^\/[A-Za-z0-9 ._()+/-]*\.app$/;

/** The AppleScript that asks macOS for the administrator prompt and runs the
 * ownership change. Exported for tests. */
export function ownershipRepairScript(bundlePath, uid, gid) {
  if (!SAFE_BUNDLE_PATH.test(bundlePath ?? "") || bundlePath.includes("..") || bundlePath.split("/").length < 3) {
    throw new Error("Atomic is installed somewhere this repair does not handle.");
  }
  if (!Number.isInteger(uid) || !Number.isInteger(gid) || uid <= 0 || gid < 0) {
    throw new Error("This account cannot own the app.");
  }
  const command = `/usr/sbin/chown -R -h ${uid}:${gid} '${bundlePath}'`;
  const quoted = command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `do shell script "${quoted}" with prompt "Atomic needs a one-time approval so it can update itself." with administrator privileges`;
}

/** The person closed or cancelled the macOS password dialog (osascript
 * reports error -128 / "User canceled"). Anything else is a failure. */
export function isApprovalCancelled(error) {
  return Boolean(error && typeof error === "object" && error.cancelled === true);
}

/** What osascript said, trimmed so a log line stays one readable line. */
function osascriptDetail(error, stderr) {
  const text = String(stderr ?? "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (text) return text;
  if (error?.killed) return "osascript was stopped after waiting too long for an answer";
  return String(error?.message ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
}

export function defaultRun(script, exec = execFile) {
  return new Promise((resolve, reject) => {
    exec("/usr/bin/osascript", ["-e", script], { timeout: 5 * 60 * 1000 }, (error, _stdout, stderr) => {
      if (!error) return resolve();
      const cancelled = /-128|canceled|cancelled/i.test(String(stderr));
      const failure = new Error(cancelled ? "Approval was cancelled." : "The administrator approval did not go through.");
      // Kept for the updater log. The person only sees the short message.
      failure.cancelled = cancelled;
      failure.detail = osascriptDetail(error, stderr);
      failure.exitCode = typeof error.code === "number" ? error.code : null;
      reject(failure);
    });
  });
}

/** Give the bundle to the signed-in person. macOS shows its own password
 * dialog; nothing is stored and nothing runs unless the person approves. */
export async function repairBundleOwnership({
  bundlePath,
  uid = process.getuid?.(),
  gid = process.getgid?.(),
  run = defaultRun,
} = {}) {
  await run(ownershipRepairScript(bundlePath, uid, gid));
}
