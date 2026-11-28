// 1Password agent access setup: writes the service-account env file (0600),
// installs the op loader, verifies with `op whoami`. Never returns or logs the
// token itself. Spec: docs/specs/onepassword-agent-access/spec.md
import { execFile } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";

const atomicDir = (homeDir) => join(homeDir, ".config", "atomic");
const envPath = (homeDir) => join(atomicDir(homeDir), "service-account.env");
const loaderPath = (homeDir) => join(atomicDir(homeDir), "op-loader.sh");

export function writeServiceAccountEnv({ homeDir, token }) {
  const clean = String(token ?? "").trim();
  if (!clean.startsWith("ops_")) {
    throw new Error("That does not look like a 1Password service-account token. Copy it from the service account in 1Password (Developer, Service Accounts).");
  }
  mkdirSync(atomicDir(homeDir), { recursive: true, mode: 0o700 });
  writeFileSync(envPath(homeDir), `OP_SERVICE_ACCOUNT_TOKEN=${clean}\n`, { mode: 0o600 });
  chmodSync(envPath(homeDir), 0o600); // umask may widen the mode on write
  return { path: envPath(homeDir) };
}

// ponytail: install-if-absent; loader drift handled by a version comment, never silent overwrite
export function installLoader({ homeDir, resourcesDir }) {
  const dest = loaderPath(homeDir);
  if (existsSync(dest)) return { path: dest, status: "exists" };
  mkdirSync(atomicDir(homeDir), { recursive: true, mode: 0o700 });
  copyFileSync(join(resourcesDir, "op-loader.sh"), dest);
  chmodSync(dest, 0o755);
  return { path: dest, status: "installed" };
}

// Non-blocking default: the Electron main process must never wait on `op`
// with a sync spawn (electron/cua-launch.test.mjs guards this), so the real
// run goes through execFile and resolves with a sync-spawn-shaped result.
const execOp = (command, args, options) => new Promise((resolve) => {
  execFile(command, args, options, (error, stdout, stderr) => resolve({
    error: error ?? undefined,
    status: error ? (typeof error.code === "number" ? error.code : 1) : 0,
    stdout,
    stderr,
  }));
});

export async function verifyServiceAccount({ spawnFn = execOp, env = process.env } = {}) {
  const result = await spawnFn("op", ["whoami"], { env, encoding: "utf8", timeout: 15000 });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.error || result.status !== 0) {
    return { ok: false, detail: "1Password CLI could not sign in. Check that the service account exists and is scoped to the agent vault." };
  }
  if (!out.includes("User Type:         SERVICE_ACCOUNT") && !out.includes("SERVICE_ACCOUNT")) {
    return { ok: false, detail: "Signed in, but not as a service account. Use the token from the service account, not a personal sign-in." };
  }
  return { ok: true, detail: "Signed in as a 1Password service account." };
}
