// The bundled npm ships as one archive in Resources/npm and is extracted on
// first use. These tests build a packaged-layout fixture (a Resources folder
// holding npm/npm-<version>.tgz), let the server extract it, and RUN the
// result the way engine installs do: `<node> npm-cli.js --version`.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";

import { BUNDLED_NPM_VERSION, NPM_REQUIRED_FILES, bundledNpmArchiveName, ensureBundledNpm, integrityOf, npmRuntimeDir } from "./bundled-npm.ts";
import { npmLaunch } from "./node-runtime.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-bundled-npm-"));
  dirs.push(dir);
  return dir;
};
afterEach(async () => {
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

const REPO = join(dirname(fileURLToPath(import.meta.url)), "..");
const STAGED_REAL_NPM = join(REPO, "dist-native", "npm", bundledNpmArchiveName());

/** A registry-shaped tarball (top folder `package/`) of a tiny fake npm
 * whose CLI prints its version, plus a packaged Resources folder holding it. */
function fakeNpm(version: string, { omit = [] as string[] } = {}) {
  const src = scratch();
  const pkg = join(src, "package");
  const files: Record<string, string> = {
    "package.json": JSON.stringify({ name: "npm", version }),
    "bin/npm-cli.js": `require("../lib/cli/entry.js")\n`,
    "lib/cli/entry.js": `require("@npmcli/config"); if (process.argv.includes("--version")) console.log(${JSON.stringify(version)})\n`,
    "node_modules/@npmcli/config/package.json": JSON.stringify({ name: "@npmcli/config", main: "index.js" }),
    "node_modules/@npmcli/config/index.js": "module.exports = {}\n",
  };
  for (const [name, text] of Object.entries(files)) {
    if (omit.includes(name)) continue;
    mkdirSync(dirname(join(pkg, name)), { recursive: true });
    writeFileSync(join(pkg, name), text);
  }
  const resources = scratch();
  mkdirSync(join(resources, "npm"));
  const archive = join(resources, "npm", bundledNpmArchiveName(version));
  tar.c({ gzip: true, cwd: src, file: archive, sync: true, portable: true }, ["package"]);
  return { resources, archive, integrity: integrityOf(readFileSync(archive)) };
}

const runVersion = (launch: NonNullable<ReturnType<typeof npmLaunch>>) =>
  spawnSync(launch.command, [...launch.args, "--version"], { encoding: "utf8", env: { ...process.env, ...launch.env }, timeout: 60_000 });

describe("the bundled npm archive", () => {
  it("is extracted on first use into the data folder and runs from there", () => {
    const { resources, integrity } = fakeNpm("9.9.9");
    const data = scratch();
    const cli = ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity });
    expect(cli).toBe(join(npmRuntimeDir(data, "9.9.9"), "bin", "npm-cli.js"));
    for (const file of NPM_REQUIRED_FILES) expect(existsSync(join(npmRuntimeDir(data, "9.9.9"), file))).toBe(true);

    const launch = npmLaunch({
      env: { OMB_RESOURCES_PATH: resources },
      execPath: process.execPath,
      electron: false,
      baseDir: data,
      bundledNpm: (resourcesPath, baseDir) => ensureBundledNpm({ resourcesPath, baseDir, version: "9.9.9", integrity }),
    });
    expect(launch?.source).toBe("bundled");
    const result = runVersion(launch!);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe("9.9.9");
  });

  it("reuses the extracted copy on later runs", () => {
    const { resources, integrity } = fakeNpm("9.9.9");
    const data = scratch();
    const cli = ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity })!;
    const before = statSync(cli).mtimeMs;
    expect(ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity })).toBe(cli);
    expect(statSync(cli).mtimeMs).toBe(before);
  });

  it("refuses an archive that fails the pinned SHA-512, extracting nothing", () => {
    const { resources } = fakeNpm("9.9.9");
    const data = scratch();
    expect(() => ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity: integrityOf(Buffer.from("other")) })).toThrow(/SHA-512/);
    expect(existsSync(npmRuntimeDir(data, "9.9.9"))).toBe(false);
  });

  it("refuses an npm without its own node_modules (the 0.1.121 and 0.1.122 bug), leaving nothing half-done", () => {
    const { resources, integrity } = fakeNpm("9.9.9", { omit: ["node_modules/@npmcli/config/package.json"] });
    const data = scratch();
    expect(() => ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity })).toThrow(/node_modules\/@npmcli\/config\/package.json is missing/);
    expect(existsSync(npmRuntimeDir(data, "9.9.9"))).toBe(false);
  });

  it("repairs a damaged extraction instead of using it", () => {
    const { resources, integrity } = fakeNpm("9.9.9");
    const data = scratch();
    const cli = ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity })!;
    const dep = join(npmRuntimeDir(data, "9.9.9"), "node_modules", "@npmcli", "config", "package.json");
    rmSync(dep);
    expect(ensureBundledNpm({ resourcesPath: resources, baseDir: data, version: "9.9.9", integrity })).toBe(cli);
    expect(existsSync(dep)).toBe(true);
  });

  it("is absent, not an error, when the build ships no archive", () => {
    expect(ensureBundledNpm({ resourcesPath: scratch(), baseDir: scratch() })).toBeNull();
  });

  // The real pinned npm, when `pnpm build:npm` has staged it (CI's Windows
  // build and any packaging checkout): the exact archive that ships.
  it.runIf(existsSync(STAGED_REAL_NPM))(`runs the real bundled npm ${BUNDLED_NPM_VERSION} from a packaged layout`, () => {
    const resources = scratch();
    mkdirSync(join(resources, "npm"));
    writeFileSync(join(resources, "npm", bundledNpmArchiveName()), readFileSync(STAGED_REAL_NPM));
    const data = scratch();
    const launch = npmLaunch({ env: { OMB_RESOURCES_PATH: resources }, execPath: process.execPath, electron: false, baseDir: data });
    expect(launch?.source).toBe("bundled");
    const result = runVersion(launch!);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim()).toBe(BUNDLED_NPM_VERSION);
  });
});
