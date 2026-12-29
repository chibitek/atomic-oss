import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { addonAppliesToBot, addonById } from "../shared/addons.ts";
import { addonSkillCapabilities } from "./addons.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { loadBundledSkills, selectBundledSkills } from "./skill-library.ts";
import { PINNED, RUNNER_TEMPLATE, RunnerError, checkArgs, checkLock, enginePath, installDir, scrubbedEnv, spawnFailure } from "../skills/impeccable/scripts/detect.mjs";

const ROOT = join(SERVER_ROOT, "..");
const SKILL_DIR = join(ROOT, "skills", "impeccable");
const ADDON = addonById("impeccable");
const LOCK = readFileSync(join(RUNNER_TEMPLATE, "package-lock.json"), "utf8");
const engineer = { tier: "engineering" as const };

const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? files(path) : [path];
});

describe("Impeccable add-on", () => {
  it("is off until switched on, then reaches Engineering bots or a bot set to On", () => {
    expect(ADDON.defaultOn).toBe(false);
    expect(addonAppliesToBot(ADDON, ADDON.defaultOn, engineer)).toBe(false);
    expect(addonAppliesToBot(ADDON, true, engineer)).toBe(true);
    expect(addonAppliesToBot(ADDON, true, { tier: "writing" })).toBe(false);
    expect(addonAppliesToBot(ADDON, false, { tier: "writing", addons: { impeccable: "on" } })).toBe(true);
    expect(addonAppliesToBot(ADDON, true, { ...engineer, addons: { impeccable: "off" } })).toBe(false);
  });

  it("goes only to engines with a shell to run the detector in", () => {
    const only = (id: string) => id === "impeccable";
    expect(addonSkillCapabilities(only, engineer, "codex")).toEqual([ADDON.capability]);
    expect(addonSkillCapabilities(only, engineer, "claudeAgent")).toEqual([ADDON.capability]);
    for (const kind of ["openai-compat", "grok", "boxAgent", "appleIntelligence"]) expect(addonSkillCapabilities(only, engineer, kind), kind).toEqual([]);
  });

  it("ships its skill behind the add-on's capability, at the pinned version", () => {
    const skills = loadBundledSkills(join(ROOT, "skills"));
    const skill = skills.find((entry) => entry.manifest.id === "impeccable")!;
    expect(skill.manifest.requiredCapabilities).toEqual([ADDON.capability]);
    expect(skill.manifest.version).toBe(ADDON.version);
    expect(PINNED.version).toBe(ADDON.version);
    for (const request of ["/impeccable src/components", "run a design slop check on the landing page"]) {
      expect(selectBundledSkills(request, [ADDON.capability], skills).map((entry) => entry.manifest.id), request).toContain("impeccable");
      expect(selectBundledSkills(request, [], skills).map((entry) => entry.manifest.id), request).not.toContain("impeccable");
    }
  });
});

describe("Impeccable runner", () => {
  it("pins impeccable 4.13.20 and engine 0.1.55 by integrity, with no install scripts", () => {
    expect(() => checkLock(LOCK)).not.toThrow();
    const pkg = JSON.parse(readFileSync(join(RUNNER_TEMPLATE, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    expect(pkg.dependencies).toEqual({ impeccable: "4.13.20" });
    const lock = JSON.parse(LOCK) as { packages: Record<string, { version?: string; integrity?: string; hasInstallScript?: boolean; resolved?: string }> };
    const tamper = (name: string, change: object) => JSON.stringify({ ...lock, packages: { ...lock.packages, [name]: { ...lock.packages[name], ...change } } });
    expect(() => checkLock(tamper("node_modules/impeccable", { version: "4.8.0" }))).toThrow(RunnerError);
    expect(() => checkLock(tamper("node_modules/impeccable", { integrity: "sha512-x" }))).toThrow(/reviewed integrity/);
    expect(() => checkLock(tamper("node_modules/@impeccable/cli-darwin-arm64", { hasInstallScript: true }))).toThrow(/install script/);
    expect(() => checkLock(tamper("node_modules/@impeccable/cli-linux-x64", { version: "0.1.17" }))).toThrow(/not 0\.1\.55/);
    expect(() => checkLock(tamper("node_modules/@impeccable/cli-linux-x64", { resolved: "https://evil.example/x.tgz" }))).toThrow(/unpinned/);
  });

  it("runs only detect with read-only flags, and only local URLs", () => {
    expect(checkArgs(["detect", "src/components", "--json"])).toEqual(["src/components", "--json"]);
    expect(checkArgs(["--scope", "type,layout", "--viewport=390x844", "http://localhost:5173/"])).toEqual(["--scope", "type,layout", "--viewport=390x844", "http://localhost:5173/"]);
    expect(checkArgs(["http://127.0.0.1:3000"])).toEqual(["http://127.0.0.1:3000"]);
    for (const command of ["install", "live", "hooks", "update", "link", "telemetry"]) expect(() => checkArgs([command]), command).toThrow(/only runs detect/);
    for (const flag of ["--cdp", "--cdp=9222", "--target", "--global"]) expect(() => checkArgs(["detect", flag]), flag).toThrow(/does not allow/);
    expect(() => checkArgs(["https://client.example.com"])).toThrow(/localhost/);
    expect(() => checkArgs(["--scope"])).toThrow(/needs a value/);
  });

  it("gives the engine an allowlisted environment with usage data and update checks off", () => {
    const env = scrubbedEnv({ PATH: "/usr/bin", HOME: "/Users/user", OPENAI_API_KEY: "sk-x", ANTHROPIC_API_KEY: "a", GITHUB_TOKEN: "g", IMPECCABLE_BIN: "/tmp/evil", DO_NOT_TRACK: "0" }, "/data/addons/impeccable/4.13.20");
    expect(env).toMatchObject({ PATH: "/usr/bin", DO_NOT_TRACK: "1", IMPECCABLE_NO_TELEMETRY: "1", IMPECCABLE_NO_UPDATE_CHECK: "1" });
    expect(env.HOME).toBe(join("/data/addons/impeccable/4.13.20", "home"));
    expect(env.IMPECCABLE_HOME).toBe(join("/data/addons/impeccable/4.13.20", "home", ".impeccable"));
    for (const key of ["OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GITHUB_TOKEN", "IMPECCABLE_BIN"]) expect(env, key).not.toHaveProperty(key);
  });

  it("installs into Atomic's data folder, never a global location", () => {
    expect(installDir({ OMB_DATA_DIR: "/data" })).toBe(join("/data", "addons", "impeccable", "4.13.20"));
    expect(installDir({ ATOMIC_IMPECCABLE_DIR: "/tmp/x" })).toBe("/tmp/x");
    expect(enginePath("/d", "darwin", "arm64")).toBe(join("/d", "node_modules", "@impeccable", "cli-darwin-arm64", "bin", "impeccable"));
    expect(enginePath("/d", "win32", "x64")).toBe(join("/d", "node_modules", "@impeccable", "cli-windows-x64", "bin", "impeccable.exe"));
    expect(enginePath("/d", "freebsd", "x64")).toBeNull();
  });

  it("stops at a macOS Gatekeeper block and never works around it", () => {
    expect(spawnFailure({ signal: "SIGKILL" }, "darwin")).toMatch(/never works around Gatekeeper/);
    expect(spawnFailure({ error: Object.assign(new Error("denied"), { code: "EACCES" }) }, "darwin")).toMatch(/not code-signed/);
    expect(spawnFailure({ signal: null }, "darwin")).toBeNull();
    for (const file of files(SKILL_DIR)) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/\bxattr\b|\bspctl\b|com\.apple\.quarantine/);
    }
  });
});
