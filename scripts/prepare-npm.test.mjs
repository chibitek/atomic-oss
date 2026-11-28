import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { NPM_INTEGRITY, NPM_TARBALL_URL, NPM_VERSION, nodeSupportsNpm, prepareNpm, verifyIntegrity } from "./prepare-npm.mjs";

const sri = (bytes) => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;

describe("bundled npm staging", () => {
  const dirs = [];
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  it("pins an official registry tarball by version and SHA-512", () => {
    expect(NPM_TARBALL_URL).toBe(`https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz`);
    expect(NPM_INTEGRITY).toMatch(/^sha512-[A-Za-z0-9+/]+=*$/);
  });

  it("accepts matching bytes and refuses anything else", () => {
    const bytes = Buffer.from("npm");
    expect(verifyIntegrity(bytes, sri(bytes))).toBe(true);
    expect(() => verifyIntegrity(Buffer.from("tampered"), sri(bytes))).toThrow(/SHA-512 verification/);
    expect(() => verifyIntegrity(bytes, "md5-abc")).toThrow(/unsupported integrity/);
  });

  it("refuses a download that fails verification and stages nothing", async () => {
    const root = mkdtempSync(join(tmpdir(), "npm-stage-"));
    dirs.push(root);
    await expect(prepareNpm({ root, download: async () => Buffer.from("not npm") })).rejects.toThrow(/SHA-512/);
  });

  it("knows which Node versions npm supports, including Electron 43's Node 24.18", () => {
    expect(nodeSupportsNpm("v24.18.1")).toBe(true);
    expect(nodeSupportsNpm("22.22.3")).toBe(true);
    expect(nodeSupportsNpm("26.0.0")).toBe(true);
    expect(nodeSupportsNpm("24.14.0")).toBe(false);
    expect(nodeSupportsNpm("20.19.0")).toBe(false);
    expect(nodeSupportsNpm("nope")).toBe(false);
  });
});
