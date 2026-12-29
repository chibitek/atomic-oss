import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { augmentedPath, registerPathDir, resetPathCacheForTests } from "./env-path.ts";
import { bundledNpmCli, ensureNodeShim, ensureNpxShim, nodeRuntimeStatus, nodeShimDir, nodeShimScript, npmLaunch } from "./node-runtime.ts";
import { removeTempDir } from "./testing/cleanup.ts";

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-node-runtime-"));
  dirs.push(dir);
  return dir;
};

afterEach(async () => {
  resetPathCacheForTests();
  for (const dir of dirs.splice(0)) await removeTempDir(dir);
});

describe("which npm Atomic runs", () => {
  const resources = "/Applications/Atomic.app/Contents/Resources";
  const extracted = "/Users/me/.atomic-app/tools/npm-runtime/12.2.0/bin/npm-cli.js";

  it("prefers the bundled npm, extracted from Resources and run on Electron's own Node", () => {
    const seen: string[] = [];
    const launch = npmLaunch({
      env: { OMB_RESOURCES_PATH: resources },
      execPath: "/Applications/Atomic.app/Contents/MacOS/Atomic",
      electron: true,
      baseDir: "/Users/me/.atomic-app",
      bundledNpm: (resourcesPath, baseDir) => (seen.push(`${resourcesPath}|${baseDir}`), extracted),
      systemNpm: () => true,
    });
    expect(seen).toEqual([`${resources}|/Users/me/.atomic-app`]);
    expect(launch).toEqual({
      command: "/Applications/Atomic.app/Contents/MacOS/Atomic",
      args: [extracted],
      env: { ELECTRON_RUN_AS_NODE: "1" },
      source: "bundled",
    });
  });

  it("runs the bundled npm on plain Node without the Electron switch", () => {
    const launch = npmLaunch({ env: { OMB_RESOURCES_PATH: resources }, execPath: "/usr/local/bin/node", electron: false, bundledNpm: () => extracted });
    expect(launch?.env).toEqual({});
    expect(launch?.source).toBe("bundled");
  });

  it("falls back to npm on PATH when the bundle is missing or broken, and reports none when there is neither", () => {
    expect(npmLaunch({ env: { OMB_RESOURCES_PATH: resources }, bundledNpm: () => null, systemNpm: () => true })).toMatchObject({ command: "npm", source: "system" });
    expect(npmLaunch({ env: { OMB_RESOURCES_PATH: resources }, bundledNpm: () => { throw new Error("failed its SHA-512 check"); }, systemNpm: () => true })).toMatchObject({ source: "system" });
    expect(npmLaunch({ env: {}, exists: () => false, systemNpm: () => false })).toBeNull();
    expect(nodeRuntimeStatus({ env: {}, exists: () => false, systemNpm: () => false })).toEqual({ npm: "missing" });
  });

  it("never looks for a bundle without the packaged resources path", () => {
    expect(bundledNpmCli({ env: {}, exists: () => true, bundledNpm: () => extracted })).toBeNull();
  });
});

describe("the node shim", () => {
  it("runs Electron as Node and clears the switch for anything it starts", () => {
    const text = nodeShimScript("/Applications/Atomic.app/Contents/MacOS/Atomic", "/data/clear.cjs", "darwin");
    expect(text.startsWith("#!/bin/sh\n")).toBe(true);
    expect(text).toContain(`ELECTRON_RUN_AS_NODE=1 exec '/Applications/Atomic.app/Contents/MacOS/Atomic' --require '/data/clear.cjs' "$@"`);
  });

  it("quotes paths that contain a single quote", () => {
    expect(nodeShimScript("/Apps/Bob's/Atomic", "/c.cjs", "darwin")).toContain(`'/Apps/Bob'\\''s/Atomic'`);
  });

  it("writes a Windows .cmd shim", () => {
    expect(nodeShimScript("C:\\Atomic\\Atomic.exe", "C:\\data\\clear.cjs", "win32")).toContain(`"C:\\Atomic\\Atomic.exe" --require "C:\\data\\clear.cjs" %*`);
  });

  it.skipIf(process.platform === "win32")("is written only on Electron, and sits after every other PATH entry", () => {
    const base = scratch();
    expect(ensureNodeShim({ baseDir: base, electron: false })).toBeNull();
    const dir = ensureNodeShim({ baseDir: base, electron: true, execPath: "/x/Atomic", platform: "darwin" });
    expect(dir).toBe(nodeShimDir(base));
    const shim = join(dir!, "node");
    expect(statSync(shim).mode & 0o111).not.toBe(0);
    expect(readFileSync(join(dir!, "clear-run-as-node.cjs"), "utf8")).toContain("delete process.env.ELECTRON_RUN_AS_NODE");
    const own = scratch();
    registerPathDir(own);
    const path = augmentedPath().split(delimiter);
    expect(path[0]).toBe(own);
    expect(path.at(-1)).toBe(dir);
  });

  it.skipIf(process.platform === "win32")("rewrites the shim when the app has moved", () => {
    const base = scratch();
    ensureNodeShim({ baseDir: base, electron: true, execPath: "/old/Atomic", platform: "darwin" });
    writeFileSync(join(nodeShimDir(base), "unrelated"), "");
    ensureNodeShim({ baseDir: base, electron: true, execPath: "/new/Atomic", platform: "darwin" });
    expect(readFileSync(join(nodeShimDir(base), "node"), "utf8")).toContain("/new/Atomic");
  });

  it("puts npx beside it, run by the npm Atomic ships, and only where both exist", () => {
    const base = scratch();
    const bundled = { baseDir: base, env: { OMB_RESOURCES_PATH: "/Resources" }, bundledNpm: () => "/data/npm/bin/npm-cli.js", execPath: "/x/Atomic", platform: "darwin" as const };
    expect(ensureNpxShim({ ...bundled, electron: false })).toBeNull();
    expect(ensureNpxShim({ ...bundled, electron: true, bundledNpm: () => null })).toBeNull();
    const shim = ensureNpxShim({ ...bundled, electron: true });
    expect(shim).toBe(join(nodeShimDir(base), "npx"));
    expect(readFileSync(shim!, "utf8")).toContain(`exec '/x/Atomic' --require '${join(nodeShimDir(base), "clear-run-as-node.cjs")}' '/data/npm/bin/npx-cli.js' "$@"`);
  });
});

describe("the clear-env script", () => {
  it("keeps ELECTRON_RUN_AS_NODE out of other programs but gives it back when the engine re-runs its own runtime", async () => {
    const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join: joinPath } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const { CLEAR_ENV_SCRIPT } = await import("./node-runtime.ts");
    const dir = mkdtempSync(joinPath(tmpdir(), "omb-clear-"));
    try {
      const clear = joinPath(dir, "clear.cjs");
      writeFileSync(clear, CLEAR_ENV_SCRIPT);
      const probe = joinPath(dir, "probe.cjs");
      writeFileSync(probe, `
        const { execFile } = require("node:child_process");
        if (process.argv[2] === "child") { process.stdout.write(String(process.env.ELECTRON_RUN_AS_NODE ?? "unset")); process.exit(0); }
        const mine = String(process.env.ELECTRON_RUN_AS_NODE ?? "unset");
        // the way Gemini relaunches itself, with its own env object
        execFile(process.execPath, [__filename, "child"], { env: { ...process.env, X: "1" } }, (error, own) => {
          if (error) throw error;
          process.stdout.write(JSON.stringify({ mine, own }));
        });
      `);
      const out = execFileSync(process.execPath, ["--require", clear, probe], {
        encoding: "utf8",
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      });
      expect(JSON.parse(out)).toEqual({ mine: "unset", own: "1" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is valid JavaScript, and writes every launch to OMB_SPAWN_AUDIT when that is set", async () => {
    const { mkdtempSync, writeFileSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join: joinPath } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const { Script } = await import("node:vm");
    const { CLEAR_ENV_SCRIPT } = await import("./node-runtime.ts");
    expect(() => new Script(CLEAR_ENV_SCRIPT)).not.toThrow();
    const dir = mkdtempSync(joinPath(tmpdir(), "omb-clear-audit-"));
    try {
      const clear = joinPath(dir, "clear.cjs");
      writeFileSync(clear, CLEAR_ENV_SCRIPT);
      const probe = joinPath(dir, "probe.cjs");
      writeFileSync(probe, `require("node:child_process").execFileSync(process.execPath, ["-e", "0"]); require("node:child_process").spawn(process.execPath, ["-e", "0"]).on("close", () => {});`);
      const audit = joinPath(dir, "audit.jsonl");
      execFileSync(process.execPath, ["--require", clear, probe], { env: { ...process.env, OMB_SPAWN_AUDIT: audit } });
      const entries = readFileSync(audit, "utf8").trim().split("\n").map((line) => JSON.parse(line));
      expect(entries).toContainEqual(expect.objectContaining({ from: "engine-script", file: process.execPath, windowsHide: process.platform === "win32" }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
