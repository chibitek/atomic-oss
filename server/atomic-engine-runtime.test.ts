// The managed Atomic Engine install, with a small stand-in package served by
// an injected fetch: refused on a checksum or size mismatch (nothing left
// behind), installed and found when it matches. scripts/smoke-atomic-engine.mjs
// runs the real package on macOS and Windows CI.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { AtomicEngineAsset } from "./atomic-engine-release.ts";
import { AtomicEngineInstallError, atomicEngineHome, installAtomicEngine, managedAtomicEngine } from "./atomic-engine-runtime.ts";

const posixOnly = describe.skipIf(process.platform === "win32");

posixOnly("installing Atomic Engine", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  /** A package whose "python" answers --version like the engine does. */
  const fakePackage = () => {
    const work = mkdtempSync(join(tmpdir(), "omb-engine-pkg-"));
    dirs.push(work);
    const bin = join(work, "atomic-engine", "python", "bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "python3"), "#!/bin/sh\necho 'Atomic Engine v0.0.1 (test)'\n");
    chmodSync(join(bin, "python3"), 0o755);
    const archive = join(work, "pkg.tar.gz");
    execFileSync("tar", ["-czf", archive, "-C", work, "atomic-engine"]);
    const bytes = readFileSync(archive);
    const asset: AtomicEngineAsset = {
      version: "0.0.1-test", platform: `${process.platform}-${process.arch}`, url: "https://feed.invalid/pkg.tar.gz",
      bytes: bytes.length, sha512: createHash("sha512").update(bytes).digest("hex"),
    };
    const fetchImpl = (async () => new Response(bytes)) as unknown as typeof fetch;
    return { asset, fetchImpl, bytes };
  };
  const baseDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "omb engine base "));
    dirs.push(dir);
    return dir;
  };

  it("installs a package that matches its pin and finds it afterwards", async () => {
    const { asset, fetchImpl } = fakePackage();
    const base = baseDir();
    const progress: string[] = [];
    const installed = await installAtomicEngine({ baseDir: base, asset, fetchImpl, onProgress: (p) => progress.push(p.phase) });
    expect(installed.version).toBe("0.0.1-test");
    expect(managedAtomicEngine(base, asset)?.python).toBe(installed.python);
    expect(progress).toEqual(expect.arrayContaining(["downloading", "verifying", "installing", "checking"]));
    // nothing temporary is left beside the install
    expect(readdirSync(atomicEngineHome(base))).toEqual(["0.0.1-test"]);
  });

  it("refuses a download whose checksum differs, and leaves nothing installed", async () => {
    const { asset, fetchImpl } = fakePackage();
    const base = baseDir();
    const tampered = { ...asset, sha512: "0".repeat(128) };
    await expect(installAtomicEngine({ baseDir: base, asset: tampered, fetchImpl })).rejects.toMatchObject({ reason: "verify" });
    expect(managedAtomicEngine(base, tampered)).toBeNull();
    expect(readdirSync(atomicEngineHome(base))).toEqual([]);
  });

  it("refuses a download larger than its pin", async () => {
    const { asset, fetchImpl } = fakePackage();
    const base = baseDir();
    await expect(installAtomicEngine({ baseDir: base, asset: { ...asset, bytes: asset.bytes - 1 }, fetchImpl }))
      .rejects.toBeInstanceOf(AtomicEngineInstallError);
  });

  it("says when no package is published for this computer", async () => {
    await expect(installAtomicEngine({ baseDir: baseDir(), asset: null })).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("does not count an install whose marker is for another package", async () => {
    const { asset, fetchImpl } = fakePackage();
    const base = baseDir();
    await installAtomicEngine({ baseDir: base, asset, fetchImpl });
    expect(managedAtomicEngine(base, { ...asset, sha512: "f".repeat(128) })).toBeNull();
    expect(existsSync(join(atomicEngineHome(base), asset.version))).toBe(true);
  });
});
