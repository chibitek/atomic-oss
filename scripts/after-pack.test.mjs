import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import afterPack, { verifyAtomicCli, verifyAtomicEngine, verifyPackagedNpm } from "./after-pack.mjs";
import { NPM_ARCHIVE } from "./prepare-npm.mjs";
import { LICENSE_FILES } from "./cua-linux-release.mjs";

const temporaryDirectories = [];

function fixture() {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), "omb-after-pack-"));
  temporaryDirectories.push(appOutDir);
  const resources = path.join(appOutDir, "resources");
  const cua = path.join(resources, "cua-linux-x64");
  const licenses = path.join(cua, "licenses");
  fs.mkdirSync(licenses, { recursive: true, mode: 0o775 });
  for (const directory of [appOutDir, resources, cua, licenses]) fs.chmodSync(directory, 0o775);
  for (const name of ["cua-driver", "cua-cursor-theme", "release.json"]) {
    fs.writeFileSync(path.join(cua, name), "fixture", { mode: 0o664 });
    fs.chmodSync(path.join(cua, name), 0o664);
  }
  for (const name of LICENSE_FILES) {
    fs.writeFileSync(path.join(licenses, name), "fixture", { mode: 0o664 });
    fs.chmodSync(path.join(licenses, name), 0o664);
  }
  return { appOutDir, resources, cua, licenses };
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe.skipIf(process.platform === "win32")("Linux afterPack permissions", () => {
  it("repairs every packaged CUA ancestor and resource mode", async () => {
    const { appOutDir, resources, cua, licenses } = fixture();

    await afterPack({ electronPlatformName: "linux", appOutDir });

    for (const directory of [appOutDir, resources, cua, licenses]) {
      expect(fs.lstatSync(directory).mode & 0o777).toBe(0o755);
    }
    for (const name of ["cua-driver", "cua-cursor-theme"]) {
      expect(fs.lstatSync(path.join(cua, name)).mode & 0o777).toBe(0o755);
    }
    expect(fs.lstatSync(path.join(cua, "release.json")).mode & 0o777).toBe(0o644);
    for (const name of fs.readdirSync(licenses)) {
      expect(fs.lstatSync(path.join(licenses, name)).mode & 0o777).toBe(0o644);
    }
  });

  it("fails closed when the runtime root is replaced by a symlink", async () => {
    const { appOutDir, cua } = fixture();
    const replacement = path.join(appOutDir, "replacement");
    fs.mkdirSync(replacement);
    fs.rmSync(cua, { recursive: true });
    fs.symlinkSync(replacement, cua, "dir");
    await expect(afterPack({ electronPlatformName: "linux", appOutDir })).rejects.toThrow(
      "must be a real directory",
    );
  });

  it("fails closed when the release manifest is missing", async () => {
    const { appOutDir, cua } = fixture();
    fs.unlinkSync(path.join(cua, "release.json"));
    await expect(afterPack({ electronPlatformName: "linux", appOutDir })).rejects.toThrow();
  });

  it("leaves non-Linux package modes unchanged", async () => {
    const { appOutDir, cua } = fixture();
    await afterPack({ electronPlatformName: "darwin", appOutDir });
    expect(fs.lstatSync(cua).mode & 0o777).toBe(0o775);
    expect(fs.lstatSync(path.join(cua, "cua-driver")).mode & 0o777).toBe(0o664);
  });
});

describe("desktop browser package gate", () => {
  it("rejects a missing browser manifest instead of accepting partial resources", async () => {
    const { appOutDir, resources } = fixture();
    fs.mkdirSync(path.join(resources, "browser-engine"));
    await expect(afterPack({ electronPlatformName: "linux", arch: 1, appOutDir }))
      .rejects.toThrow(/manifest\.json/);
  });

  it("rejects an unsupported package architecture before accepting the browser", async () => {
    const { appOutDir, resources } = fixture();
    fs.mkdirSync(path.join(resources, "browser-engine"));
    await expect(afterPack({ electronPlatformName: "win32", arch: 0, appOutDir }))
      .rejects.toThrow(/Unsupported desktop browser package architecture/);
  });
});

describe("Windows x64 ships without a bundled browser", () => {
  it("refuses an unreviewed browser-engine folder in the Windows package", async () => {
    const { appOutDir, resources } = fixture();
    fs.mkdirSync(path.join(resources, "browser-engine"));
    await expect(afterPack({ electronPlatformName: "win32", arch: 1, appOutDir })).rejects.toThrow(/unreviewed browser-engine/);
  });

  it("does not ask for a browser bundle when the Windows package has none", async () => {
    const { appOutDir } = fixture();
    await expect(afterPack({ electronPlatformName: "win32", arch: 1, appOutDir })).resolves.toBeUndefined();
  });
});

describe("the packaged npm", () => {
  const staged = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "dist-native", "npm", NPM_ARCHIVE);

  it("must be exactly the pinned archive, never an unpacked folder", async () => {
    const { appOutDir } = fixture();
    const npm = path.join(appOutDir, "npm");
    fs.mkdirSync(path.join(npm, "bin"), { recursive: true });
    fs.writeFileSync(path.join(npm, "bin", "npm-cli.js"), "");
    await expect(verifyPackagedNpm(npm)).rejects.toThrow(/must hold only npm-/);
    fs.rmSync(path.join(npm, "bin"), { recursive: true });
    fs.writeFileSync(path.join(npm, NPM_ARCHIVE), "not npm");
    await expect(verifyPackagedNpm(npm)).rejects.toThrow(/SHA-512/);
  });

  it.runIf(fs.existsSync(staged))("accepts the staged pinned archive with npm's own node_modules inside", async () => {
    const { appOutDir } = fixture();
    const npm = path.join(appOutDir, "npm");
    fs.mkdirSync(npm);
    fs.copyFileSync(staged, path.join(npm, NPM_ARCHIVE));
    await expect(verifyPackagedNpm(npm)).resolves.toBeUndefined();
  });
});

describe("the terminal atomic launcher", () => {
  const repoCli = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "resources", "atomic-cli");

  it("ships atomic on macOS/Linux and atomic.cmd with its PATH helper on Windows", async () => {
    const { appOutDir } = fixture();
    const resources = path.join(appOutDir, "resources");
    fs.cpSync(repoCli, path.join(resources, "atomic-cli"), { recursive: true });
    await expect(verifyAtomicCli(resources, "linux", true)).resolves.toBeUndefined();
    expect(fs.statSync(path.join(resources, "atomic-cli", "atomic")).mode & 0o777).toBe(0o755);
    await expect(verifyAtomicCli(resources, "win32", true)).resolves.toBeUndefined();
    fs.rmSync(path.join(resources, "atomic-cli", "atomic.cmd"));
    await expect(verifyAtomicCli(resources, "win32", true)).rejects.toThrow();
  });

  it("fails closed when a real package has no launcher", async () => {
    const { appOutDir } = fixture();
    await expect(verifyAtomicCli(path.join(appOutDir, "missing"), "darwin", true)).rejects.toThrow(/ENOENT/);
  });

  it("treats a bundled engine as optional, but a staged one must be complete", async () => {
    const { appOutDir } = fixture();
    const resources = path.join(appOutDir, "resources");
    fs.mkdirSync(resources, { recursive: true });
    await expect(verifyAtomicEngine(resources, "darwin")).resolves.toBeUndefined();
    const engine = path.join(resources, "atomic-engine");
    fs.mkdirSync(path.join(engine, "python", "bin"), { recursive: true });
    await expect(verifyAtomicEngine(resources, "darwin")).rejects.toThrow(/ENOENT/);
    fs.writeFileSync(path.join(engine, "python", "bin", "python3"), "");
    fs.writeFileSync(path.join(engine, "VERSION"), "0.21.4-68432dd\n");
    await expect(verifyAtomicEngine(resources, "darwin")).resolves.toBeUndefined();
    await expect(verifyAtomicEngine(resources, "win32")).rejects.toThrow(/python\.exe/);
  });
});
