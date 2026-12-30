import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const {
  EXISTING_PROFILE_GRANT,
  createExistingProfileAuthStore,
  embeddedServeArgs,
  isExistingProfileAuthorized,
  standaloneOpenArgs,
} = require("./cua-existing-profile.cjs");

let dir;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "omb-cua-existing-profile-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe("cua existing-profile authorization store & launch args", () => {
  it("defaults to unauthorized when no preference file exists", () => {
    const store = createExistingProfileAuthStore({ getUserData: () => dir });
    expect(store.read()).toEqual({ authorized: false });
    expect(isExistingProfileAuthorized({ store, env: {} })).toBe(false);
  });

  it("persists and revokes authorization atomically with private file permissions", () => {
    const store = createExistingProfileAuthStore({ getUserData: () => dir });
    const granted = store.setAuthorized(true);
    expect(granted.authorized).toBe(true);
    expect(typeof granted.updatedAt).toBe("string");
    expect(store.read()).toMatchObject({ authorized: true });
    expect(readdirSync(dir)).toEqual(["cua-existing-profile-auth.json"]);
    if (process.platform !== "win32") {
      expect(statSync(join(dir, "cua-existing-profile-auth.json")).mode & 0o777).toBe(0o600);
    }

    const revoked = store.setAuthorized(false);
    expect(revoked.authorized).toBe(false);
    expect(store.read()).toMatchObject({ authorized: false });
  });

  it("fails closed on malformed or non-boolean preference files", () => {
    const store = createExistingProfileAuthStore({ getUserData: () => dir });
    writeFileSync(join(dir, "cua-existing-profile-auth.json"), "{not-json", "utf8");
    expect(store.read()).toEqual({ authorized: false });

    writeFileSync(
      join(dir, "cua-existing-profile-auth.json"),
      JSON.stringify({ authorized: "yes" }),
      "utf8",
    );
    expect(store.read()).toEqual({ authorized: false });
  });

  it("honors explicit OPENMAUSBOT_CUA_GRANT_EXISTING_PROFILE overrides", () => {
    const store = createExistingProfileAuthStore({ getUserData: () => dir });
    expect(isExistingProfileAuthorized({ store, env: { OPENMAUSBOT_CUA_GRANT_EXISTING_PROFILE: "1" } })).toBe(true);
    store.setAuthorized(true);
    expect(isExistingProfileAuthorized({ store, env: {} })).toBe(true);
    expect(isExistingProfileAuthorized({ store, env: { OPENMAUSBOT_CUA_GRANT_EXISTING_PROFILE: "0" } })).toBe(false);
  });

  it("builds embedded serve args with or without --grant existing-profile", () => {
    expect(
      embeddedServeArgs({
        socketPath: "/tmp/cua.sock",
        hostBundleId: "com.chibitek.atomic",
        existingProfileAuthorized: false,
      }),
    ).toEqual(["serve", "--embedded", "--socket", "/tmp/cua.sock", "--host-bundle-id", "com.chibitek.atomic"]);

    expect(
      embeddedServeArgs({
        socketPath: "/tmp/cua.sock",
        hostBundleId: "com.chibitek.atomic",
        existingProfileAuthorized: true,
      }),
    ).toEqual([
      "serve",
      "--embedded",
      "--socket",
      "/tmp/cua.sock",
      "--host-bundle-id",
      "com.chibitek.atomic",
      "--grant",
      EXISTING_PROFILE_GRANT,
    ]);
  });

  it("builds macOS standalone open args with or without --grant existing-profile", () => {
    expect(standaloneOpenArgs({ existingProfileAuthorized: false })).toEqual(["-a", "CuaDriver"]);
    expect(standaloneOpenArgs({ existingProfileAuthorized: true })).toEqual([
      "-n",
      "-g",
      "/Applications/CuaDriver.app",
      "--args",
      "serve",
      "--grant",
      EXISTING_PROFILE_GRANT,
    ]);
  });
});
