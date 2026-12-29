// Atomic's own uv: used only when the computer has none, never installed when
// its checksum is wrong, and kept for later starts. The archive is made here
// and served by a stand-in fetch; no request leaves the process.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ensureUvx, registerManagedUv, UV_ASSETS, uvDir } from "./uv-runtime.ts";

const made: string[] = [];
afterEach(() => { for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true }); });

function fixture() {
  const baseDir = mkdtempSync(join(tmpdir(), "uv-runtime-"));
  made.push(baseDir);
  const top = join(baseDir, "src", "uv-aarch64-apple-darwin");
  mkdirSync(top, { recursive: true });
  for (const name of ["uv", "uvx"]) writeFileSync(join(top, name), "#!/bin/sh\n", { mode: 0o755 });
  const archive = join(baseDir, "uv.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", join(baseDir, "src"), "uv-aarch64-apple-darwin"]);
  const bytes = readFileSync(archive);
  const register = vi.fn();
  const fetched = vi.fn(async () => new Response(new Uint8Array(bytes)));
  const host = (sha256: string) => ({
    baseDir, platform: "darwin" as const, arch: "arm64", installed: () => false, register, fetch: fetched as never,
    assets: { "darwin-arm64": { file: "uv-aarch64-apple-darwin.tar.gz", sha256 } },
  });
  return { baseDir, register, fetched, host, sha256: createHash("sha256").update(bytes).digest("hex") };
}

describe("managed uv", () => {
  it("leaves a uv the person already has alone", async () => {
    const { host, fetched, register, sha256 } = fixture();
    await ensureUvx({ ...host(sha256), installed: () => true });
    expect(fetched).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("fetches one once and finds it again on the next start", async () => {
    const { baseDir, host, fetched, register, sha256 } = fixture();
    expect(registerManagedUv(host(sha256))).toBe(false);
    await ensureUvx(host(sha256));
    expect(existsSync(join(uvDir(baseDir), "uvx"))).toBe(true);
    expect(register).toHaveBeenCalledWith(uvDir(baseDir));
    await ensureUvx(host(sha256));
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(registerManagedUv(host(sha256))).toBe(true);
  });

  it("uses nothing whose checksum is wrong, and says so", async () => {
    const { baseDir, host, register } = fixture();
    await expect(ensureUvx(host("0".repeat(64)))).rejects.toThrow(/checksum/);
    expect(existsSync(uvDir(baseDir))).toBe(false);
    expect(register).not.toHaveBeenCalled();
  });

  it("pins a release for every computer Atomic runs on", () => {
    expect(Object.keys(UV_ASSETS).sort()).toEqual(["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "win32-arm64", "win32-x64"]);
    for (const asset of Object.values(UV_ASSETS)) expect(asset.sha256).toMatch(/^[a-f0-9]{64}$/);
  });
});
