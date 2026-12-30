const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const os = require("node:os");
const path = require("node:path");
const { setTimeout: delay } = require("node:timers/promises");

const EXISTING_PROFILE_GRANT = "existing-profile";
const DEFAULT_STANDALONE_APP = "/Applications/CuaDriver.app";

function createExistingProfileAuthStore({
  getUserData,
  fileSystem = fs,
  temporaryId = randomUUID,
  processId = process.pid,
  fileName = "cua-existing-profile-auth.json",
}) {
  return Object.freeze({
    read() {
      const descriptorPath = path.join(getUserData(), fileName);
      try {
        const raw = fileSystem.readFileSync(descriptorPath, "utf8");
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && typeof parsed.authorized === "boolean") {
          return {
            authorized: parsed.authorized,
            ...(typeof parsed.updatedAt === "string" ? { updatedAt: parsed.updatedAt } : {}),
          };
        }
      } catch {
        // Missing or unreadable preference fails closed to unauthorized.
      }
      return { authorized: false };
    },

    setAuthorized(authorized) {
      const userData = getUserData();
      fileSystem.mkdirSync(userData, { recursive: true });
      const descriptorPath = path.join(userData, fileName);
      const temporaryPath = `${descriptorPath}.${processId}.${temporaryId()}.tmp`;
      const record = {
        schemaVersion: 1,
        authorized: Boolean(authorized),
        updatedAt: new Date().toISOString(),
      };
      let handle;

      try {
        try {
          fileSystem.chmodSync(userData, 0o700);
        } catch {
          // Windows does not expose meaningful POSIX directory modes.
        }
        handle = fileSystem.openSync(temporaryPath, "wx", 0o600);
        fileSystem.writeFileSync(handle, `${JSON.stringify(record, null, 2)}\n`, "utf8");
        fileSystem.fsyncSync(handle);
        fileSystem.closeSync(handle);
        handle = undefined;
        fileSystem.renameSync(temporaryPath, descriptorPath);
        try {
          fileSystem.chmodSync(descriptorPath, 0o600);
        } catch {
          // Windows does not expose meaningful POSIX file modes.
        }
      } catch (error) {
        if (handle !== undefined) {
          try {
            fileSystem.closeSync(handle);
          } catch {}
        }
        try {
          fileSystem.unlinkSync(temporaryPath);
        } catch {
          // Temporary file may not exist or may already have been renamed.
        }
        throw error;
      }

      return { authorized: record.authorized, updatedAt: record.updatedAt };
    },
  });
}

function isExistingProfileAuthorized({ store, env = process.env } = {}) {
  const override = env?.OPENMAUSBOT_CUA_GRANT_EXISTING_PROFILE;
  if (override === "0") return false;
  if (override === "1") return true;
  return Boolean(store?.read?.()?.authorized);
}

function embeddedServeArgs({ socketPath, hostBundleId, existingProfileAuthorized = false }) {
  const args = ["serve", "--embedded", "--socket", socketPath, "--host-bundle-id", hostBundleId];
  if (existingProfileAuthorized) {
    args.push("--grant", EXISTING_PROFILE_GRANT);
  }
  return args;
}

function standaloneOpenArgs({
  appPath = DEFAULT_STANDALONE_APP,
  existingProfileAuthorized = false,
} = {}) {
  if (existingProfileAuthorized) {
    return ["-n", "-g", appPath, "--args", "serve", "--grant", EXISTING_PROFILE_GRANT];
  }
  return ["-a", "CuaDriver"];
}

async function startEmbeddedWithExistingProfileGrant({
  binary,
  driverBinary,
  hostBundleId,
  cuaEnv,
  signal,
  socketAlive,
  spawnProcess,
  fileSystem = fs,
  temporaryId = randomUUID,
  processId = process.pid,
}) {
  const socketPath = path.join(os.tmpdir(), `cua-${processId}-${temporaryId().slice(0, 8)}.sock`);
  const child = spawnProcess(
    driverBinary,
    embeddedServeArgs({ socketPath, hostBundleId, existingProfileAuthorized: true }),
    {
      env: {
        ...process.env,
        ...cuaEnv,
        CUA_DRIVER_EMBEDDED: "1",
        CUA_DRIVER_HOST_BUNDLE_ID: hostBundleId,
        CUA_DRIVER_PARENT_LIVENESS_STDIN: "1",
      },
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    if (stderr.length < 4_096) stderr += chunk.toString("utf8");
  });
  let exited = false;
  let exitError = null;
  const exitPromise = new Promise((resolve) => {
    child.once("error", (err) => {
      exited = true;
      exitError = err;
      resolve();
    });
    child.once("exit", (code, sig) => {
      exited = true;
      if (code !== 0) {
        const detail = stderr.trim().split(/\r?\n/).pop();
        exitError = new Error(detail || `cua-driver exited (${sig ?? code})`);
      }
      resolve();
    });
  });

  const stopChild = async () => {
    try { child.stdin?.end(); } catch {}
    if (!exited) await Promise.race([exitPromise, delay(1_500)]);
    if (!exited) {
      try { child.kill("SIGTERM"); } catch {}
      await Promise.race([exitPromise, delay(1_000)]);
    }
    if (!exited) {
      try { child.kill("SIGKILL"); } catch {}
      await Promise.race([exitPromise, delay(500)]);
    }
    try { fileSystem.unlinkSync(socketPath); } catch {}
  };

  const onAbort = () => { void stopChild(); };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    for (let i = 0; i < 100; i++) {
      signal.throwIfAborted();
      if (exited) {
        throw exitError ?? new Error("cua-driver exited before opening its embedded socket");
      }
      if (await socketAlive(socketPath)) {
        signal.throwIfAborted();
        return {
          host: { stop: stopChild },
          connection: {
            mode: "embedded",
            socketPath,
            mcpCommand: binary,
            mcpArgs: ["mcp", "--embedded", "--socket", socketPath],
            mcpEnv: { ...cuaEnv, CUA_DRIVER_EMBEDDED: "1", CUA_DRIVER_HOST_BUNDLE_ID: hostBundleId },
            existingProfileAuthorized: true,
          },
        };
      }
      await delay(100, undefined, { signal });
    }
    throw new Error("embedded cua-driver with existing-profile grant did not become ready in time");
  } catch (err) {
    await stopChild();
    throw err;
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

module.exports = {
  DEFAULT_STANDALONE_APP,
  EXISTING_PROFILE_GRANT,
  createExistingProfileAuthStore,
  embeddedServeArgs,
  isExistingProfileAuthorized,
  standaloneOpenArgs,
  startEmbeddedWithExistingProfileGrant,
};
