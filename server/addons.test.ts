import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";

import { ADDONS, addonAppliesToBot, addonById, addonDelivery, isAddonId, isNewerVersion, type AddonDefinition, type PluginAddon } from "../shared/addons.ts";
import { BOT_TIERS } from "../shared/engine-tiers.ts";
import { MAX_ADDON_INSTRUCTIONS_BYTES, addonDir, addonInstructions, addonSkillCapabilities, addonTurn, threatScanApplies, type AddonResources } from "./addons.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { checkReticleLock } from "./reticle.ts";

const ROOT = join(SERVER_ROOT, "..");
const PONYTAIL = addonById("ponytail") as PluginAddon;
const SOURCE = join(ROOT, "resources", "plugins", "ponytail");
const MARKER = "PONYTAIL MODE ACTIVE — level: full";
const LAUNCHER = "/data/rtk/bin/rtk";
const RETICLE_SERVER = { command: "/usr/bin/node", args: ["/data/addons/reticle/node_modules/@reticlehq/server/bin/reticle.js", "mcp"], env: { RETICLE_TELEMETRY: "0" } };

const dirs: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "omb-addons-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

/** Everything present: the vetted plugin, RTK, an installed Reticle and the UI library. */
const everything = (overrides: Partial<AddonResources> = {}): AddonResources => ({
  pluginDir: () => SOURCE,
  rtk: () => LAUNCHER,
  mcpServer: () => RETICLE_SERVER,
  skillLibrary: (addon) => addon.id === "ui-skills" ? join(ROOT, "resources", "skills", "ui-library") : null,
  ...overrides,
});
const onlyPonytail = (id: string) => id === "ponytail";

describe("add-on registry", () => {
  it("has one row per owner-approved add-on, with its default and reach", () => {
    const rows = Object.fromEntries(ADDONS.map((addon) => [addon.id, { kind: addon.kind, on: addon.defaultOn, tiers: [...addon.defaultTiers] }]));
    expect(rows).toEqual({
      ponytail: { kind: "plugin", on: true, tiers: ["engineering"] },
      rtk: { kind: "command-filter", on: true, tiers: ["engineering"] },
      "github-threat-recon": { kind: "skills", on: true, tiers: [...BOT_TIERS] },
      "ui-skills": { kind: "skills", on: false, tiers: ["engineering"] },
      reticle: { kind: "mcp-server", on: false, tiers: ["engineering"] },
      skillspector: { kind: "skill-scanner", on: false, tiers: [...BOT_TIERS] },
      impeccable: { kind: "skills", on: false, tiers: ["engineering"] },
    });
  });

  it("names, describes, licenses, sources and pins every add-on, with its attribution", () => {
    const notice = readFileSync(join(ROOT, "NOTICE"), "utf8");
    for (const addon of ADDONS as readonly AddonDefinition[]) {
      expect(addon.name.trim(), addon.id).not.toBe("");
      expect(addon.description.length, addon.id).toBeGreaterThan(40);
      expect(addon.description, addon.id).not.toMatch(/—/);
      expect(addon.license, addon.id).not.toBe("");
      expect(addon.version, addon.id).toMatch(/^\d+\.\d+\.\d+$/);
      expect(addon.commit, addon.id).not.toBe("");
      if (addon.upstream !== null) expect(addon.upstream, addon.id).toMatch(/^[\w.-]+\/[\w.-]+$/);
      expect(existsSync(join(ROOT, addon.vendored)), addon.vendored).toBe(true);
      expect(notice, addon.id).toContain(addon.kind === "skills" ? addon.vendored : `${addon.name} v${addon.version}`);
      expect(isAddonId(addon.id)).toBe(true);
    }
    expect(isAddonId("unknown")).toBe(false);
  });

  it("pins Ponytail against its vetted folder", () => {
    const manifest = JSON.parse(readFileSync(join(SOURCE, ".claude-plugin", "plugin.json"), "utf8")) as { name: string; version: string };
    expect(manifest).toMatchObject({ name: PONYTAIL.id, version: PONYTAIL.version });
    expect(readFileSync(join(SOURCE, "LICENSE"), "utf8")).toContain("MIT License");
    expect(readFileSync(join(SOURCE, "VENDORED.md"), "utf8")).toContain(`github.com/${PONYTAIL.upstream} at commit ${PONYTAIL.commit}`);
    expect(readFileSync(join(ROOT, "NOTICE"), "utf8")).toContain(`${PONYTAIL.name} v${PONYTAIL.version}`);
  });

  it("pins RTK's vendored source to the reviewed release, with its license", () => {
    const rtk = addonById("rtk");
    const vendored = JSON.parse(readFileSync(join(ROOT, "third_party", "rtk", "VENDORED.json"), "utf8")) as { version: string; commit: string; tag: string; rustc: string };
    expect(vendored).toMatchObject({ version: rtk.version, tag: `v${rtk.version}` });
    expect(vendored.commit.startsWith(rtk.commit)).toBe(true);
    expect(readFileSync(join(ROOT, "third_party", "rtk", "source", "Cargo.toml"), "utf8")).toContain(`version = "${rtk.version}"`);
    expect(readFileSync(join(ROOT, "third_party", "rtk", "source", "LICENSE"), "utf8")).toContain("Apache License");
    expect(readFileSync(join(ROOT, "NOTICE"), "utf8")).toContain(`RTK v${rtk.version}`);
    // RTK's own agent files and hook installers are not part of the build Atomic ships
    for (const path of ["CLAUDE.md", ".claude", ".github"]) expect(existsSync(join(ROOT, "third_party", "rtk", "source", path)), path).toBe(false);
  });

  it("pins Reticle's install to the reviewed npm tarball, every package by integrity, with no install scripts", () => {
    const reticle = addonById("reticle");
    const lock = readFileSync(join(ROOT, "resources", "addons", "reticle", "package-lock.json"), "utf8");
    expect(() => checkReticleLock(reticle, lock)).not.toThrow();
    const parsed = JSON.parse(lock);
    expect(parsed.packages[""].dependencies).toEqual({ [reticle.npmPackage]: reticle.version });
    const tampered = structuredClone(parsed);
    tampered.packages[`node_modules/${reticle.npmPackage}`].integrity = "sha512-AAAA";
    expect(() => checkReticleLock(reticle, JSON.stringify(tampered))).toThrow(/integrity/);
    const scripted = structuredClone(parsed);
    scripted.packages["node_modules/zod"].hasInstallScript = true;
    expect(() => checkReticleLock(reticle, JSON.stringify(scripted))).toThrow(/install script/);
  });

  it("pins SkillSpector in the vetting workflow: static, locked, scrubbed, read-only, pinned actions", () => {
    const skillspector = addonById("skillspector");
    const text = readFileSync(join(ROOT, skillspector.vendored), "utf8");
    const workflow = parse(text);
    expect(workflow.permissions).toEqual({ contents: "read" });
    expect(workflow.env.SKILLSPECTOR_COMMIT.startsWith(skillspector.commit)).toBe(true);
    for (const step of workflow.jobs.skillspector.steps) if (step.uses) expect(step.uses).toMatch(/@[0-9a-f]{40}$/);
    for (const needle of ["uv sync --locked --no-dev", "--no-llm", "env -i", "HTTPS_PROXY=http://127.0.0.1:9", "LANGSMITH_TRACING=false", "resources/plugins", "resources/skills/ui-library"]) {
      expect(text, needle).toContain(needle);
    }
  });

  it("picks one delivery per engine family", () => {
    expect(addonDelivery(PONYTAIL, "claudeAgent")).toBe("plugin-dir");
    expect(addonDelivery(PONYTAIL, "appleIntelligence")).toBe("none");
    for (const kind of ["codex", "qwenAgent", "kimiAgent", "geminiAgent", "antigravityAgent", "hermesAgent", "customAcp", "openai-compat", "mistral", "grok", "ollamaCloud", "piAgent"]) {
      expect(addonDelivery(PONYTAIL, kind)).toBe("instructions");
    }
    const rtk = addonById("rtk");
    expect(addonDelivery(rtk, "claudeAgent")).toBe("hook");
    for (const kind of ["codex", "qwenAgent", "customAcp", "piAgent"]) expect(addonDelivery(rtk, kind)).toBe("instructions");
    for (const kind of ["openai-compat", "mistral", "grok", "minimax", "ollamaCloud", "boxAgent", "appleIntelligence"]) expect(addonDelivery(rtk, kind)).toBe("none");
    expect(addonDelivery(addonById("reticle"), "codex")).toBe("mcp");
    for (const kind of ["claudeAgent", "codex", "openai-compat", "piAgent"]) expect(addonDelivery(addonById("github-threat-recon"), kind)).toBe("scan");
    expect(addonDelivery(addonById("github-threat-recon"), "appleIntelligence")).toBe("none");
    expect(addonDelivery(addonById("skillspector"), "claudeAgent")).toBe("none");
  });

  it("lets a bot's own choice win over the workspace switch and the tier default", () => {
    const engineer = { tier: "engineering" as const };
    const writer = { tier: "writing" as const };
    expect(addonAppliesToBot(PONYTAIL, true, engineer)).toBe(true);
    expect(addonAppliesToBot(PONYTAIL, true, writer)).toBe(false);
    expect(addonAppliesToBot(PONYTAIL, false, engineer)).toBe(false);
    expect(addonAppliesToBot(PONYTAIL, false, { ...writer, addons: { ponytail: "on" } })).toBe(true);
    expect(addonAppliesToBot(PONYTAIL, true, { ...engineer, addons: { ponytail: "off" } })).toBe(false);
    expect(addonAppliesToBot(addonById("github-threat-recon"), true, writer)).toBe(true);
  });

  it("compares dotted release versions", () => {
    expect(isNewerVersion("4.9.0", "4.8.4")).toBe(true);
    expect(isNewerVersion("v4.8.10", "4.8.4")).toBe(true);
    expect(isNewerVersion("5", "4.8.4")).toBe(true);
    expect(isNewerVersion("4.8.4", "4.8.4")).toBe(false);
    expect(isNewerVersion("v4.8.4", "4.8.4")).toBe(false);
    expect(isNewerVersion("4.8", "4.8.4")).toBe(false);
    expect(isNewerVersion("4.10.0-beta", "4.8.4")).toBe(false);
    expect(isNewerVersion("latest", "4.8.4")).toBe(false);
  });
});

describe("addonDir", () => {
  it("finds the vetted copy in the source tree", () => {
    expect(addonDir(PONYTAIL, {})).toBe(SOURCE);
  });

  it("prefers the packaged Resources/plugins copy", () => {
    const resources = scratch();
    const plugin = join(resources, "plugins", "ponytail");
    cpSync(SOURCE, plugin, { recursive: true });
    expect(addonDir(PONYTAIL, { OMB_RESOURCES_PATH: resources })).toBe(plugin);
    expect(addonDir(PONYTAIL, {}, join(resources, "server"))).toBe(plugin);
  });

  it("ignores a directory without a plugin manifest", () => {
    const root = scratch();
    mkdirSync(join(root, "plugins", "ponytail"), { recursive: true });
    writeFileSync(join(root, "plugins", "ponytail", "README.md"), "not a plugin");
    expect(addonDir(PONYTAIL, { OMB_RESOURCES_PATH: root }, join(root, "server"))).toBeNull();
  });
});

describe("addonTurn", () => {
  const on = () => true;
  const off = () => false;
  const engineer = { tier: "engineering" as const };
  const none = { pluginDirs: [], instructions: "", skillCapabilities: [], mcpServers: {}, applied: [] };

  it("injects Ponytail's vetted rules verbatim, bounded, without front matter", () => {
    const text = addonInstructions(PONYTAIL, SOURCE)!;
    const skill = readFileSync(join(SOURCE, "skills", "ponytail", "SKILL.md"), "utf8");
    expect(text.startsWith(`${MARKER}\n\n# Ponytail\n`)).toBe(true);
    expect(skill.endsWith(`${text.slice(MARKER.length + 2)}\n`)).toBe(true);
    expect(text).not.toContain("argument-hint:");
    expect(Buffer.byteLength(text, "utf8")).toBeLessThan(MAX_ADDON_INSTRUCTIONS_BYTES);
  });

  it("gives Claude the plugin folder and the RTK hook, never injected text", () => {
    const turn = addonTurn(on, engineer, "claudeAgent", everything());
    expect(turn.pluginDirs).toEqual([SOURCE]);
    expect(turn.rtk).toEqual({ command: LAUNCHER });
    expect(turn.instructions).not.toContain(MARKER);
    // only how to get back output RTK left out; the rewrite itself is Atomic's
    expect(turn.instructions).toContain(`'${LAUNCHER}' recall <hash>`);
    expect(turn.instructions).not.toContain("git status");
    expect(turn.applied).toEqual(["ponytail", "rtk", "github-threat-recon", "ui-skills", "reticle", "impeccable"]);
  });

  it("puts each add-on's text exactly once into every other engine's system prompt", () => {
    for (const kind of ["codex", "qwenAgent", "hermesAgent", "piAgent"]) {
      const turn = addonTurn(on, engineer, kind, everything());
      expect(turn.pluginDirs).toEqual([]);
      expect(turn.rtk).toBeUndefined();
      expect(occurrences(turn.instructions, MARKER)).toBe(1);
      expect(turn.instructions).toContain("Add-on: Ponytail 4.8.4 (MIT, github.com/DietrichGebert/ponytail)");
      expect(occurrences(turn.instructions, "Add-on: RTK 0.50.0")).toBe(1);
      expect(turn.instructions).toContain(`'${LAUNCHER}' git status`);
      expect(occurrences(turn.instructions, "Add-on: UI design skills")).toBe(1);
      expect(occurrences(turn.instructions, "Add-on: Reticle 3.3.0")).toBe(1);
      expect(Buffer.byteLength(turn.instructions, "utf8")).toBeLessThanOrEqual(MAX_ADDON_INSTRUCTIONS_BYTES);
    }
  });

  it("gives API engines the rules and skills but no RTK, which has no shell to act on there", () => {
    const turn = addonTurn(onlyPonytail, engineer, "openai-compat", everything());
    expect(occurrences(turn.instructions, MARKER)).toBe(1);
    expect(addonTurn(on, engineer, "openai-compat", everything()).instructions).not.toContain("RTK");
    expect(addonTurn(on, engineer, "openai-compat", everything()).skillCapabilities).toEqual(["addon:github-threat-recon", "addon:ui-skills"]);
  });

  it("mounts Reticle only once it is installed, and only for a turn on this Mac", () => {
    expect(addonTurn(on, engineer, "codex", everything()).mcpServers).toEqual({ atomic_reticle: RETICLE_SERVER });
    expect(addonTurn(on, engineer, "codex", everything({ mcpServer: () => null })).mcpServers).toEqual({});
    expect(addonTurn(on, engineer, "codex", everything(), { local: false, fileTools: false }).mcpServers).toEqual({});
    expect(addonTurn((id) => id !== "reticle", engineer, "codex", everything()).mcpServers).toEqual({});
  });

  it("points engines with file tools at the UI library's index, and names its skills to the rest", () => {
    const withFiles = addonTurn(on, engineer, "codex", everything()).instructions;
    expect(withFiles).toContain(join(ROOT, "resources", "skills", "ui-library", "INDEX.md"));
    expect(withFiles).toContain("there is no gradient ban");
    const withoutFiles = addonTurn(on, engineer, "openai-compat", everything(), { local: true, fileTools: false }).instructions;
    expect(withoutFiles).toContain("/improve-ui");
    expect(withoutFiles).not.toContain("INDEX.md");
    expect(withoutFiles).not.toMatch(/\bbaseline-ui\b/);
  });

  it("gives nothing when switched off, to another tier, on Apple Intelligence, or without the vetted copies", () => {
    expect(addonTurn(off, engineer, "openai-compat", everything())).toEqual(none);
    expect(addonTurn(off, engineer, "claudeAgent", everything())).toEqual(none);
    expect(addonTurn(onlyPonytail, { tier: "writing" }, "openai-compat", everything())).toEqual(none);
    expect(addonTurn(on, engineer, "appleIntelligence", everything())).toEqual(none);
    const missing = everything({ pluginDir: () => null, rtk: () => null, mcpServer: () => null, skillLibrary: () => null });
    expect(addonTurn(on, engineer, "codex", missing)).toEqual({ ...none, skillCapabilities: ["addon:github-threat-recon", "addon:ui-skills", "addon:impeccable"], applied: ["github-threat-recon", "ui-skills", "impeccable"] });
  });

  it("follows the bot's own choice over the workspace switch", () => {
    expect(occurrences(addonTurn(off, { tier: "writing", addons: { ponytail: "on" } }, "codex", everything()).instructions, MARKER)).toBe(1);
    expect(addonTurn(onlyPonytail, { ...engineer, addons: { ponytail: "off" } }, "codex", everything()).instructions).toBe("");
    expect(addonTurn(off, { tier: "writing", addons: { rtk: "on" } }, "claudeAgent", everything()).rtk).toEqual({ command: LAUNCHER });
  });

  it("never delivers SkillSpector to a turn", () => {
    expect(addonTurn((id) => id === "skillspector", { tier: "engineering", addons: { skillspector: "on" } }, "claudeAgent", everything())).toEqual(none);
  });

  it("leaves out rules that would cross the size bound", () => {
    const dir = scratch();
    mkdirSync(join(dir, "skills", "ponytail"), { recursive: true });
    writeFileSync(join(dir, "skills", "ponytail", "SKILL.md"), `---\nname: ponytail\n---\n${"x".repeat(MAX_ADDON_INSTRUCTIONS_BYTES)}`);
    expect(addonTurn(onlyPonytail, engineer, "openai-compat", everything({ pluginDir: () => dir }))).toEqual(none);
  });

  it("gives skill capabilities only for skill add-ons that apply", () => {
    expect(addonSkillCapabilities(on, { tier: "writing" }, "codex")).toEqual(["addon:github-threat-recon"]);
    expect(addonSkillCapabilities(on, engineer, "codex")).toEqual(["addon:github-threat-recon", "addon:ui-skills", "addon:impeccable"]);
    expect(addonSkillCapabilities(on, { tier: "writing", addons: { "github-threat-recon": "off" } }, "codex")).toEqual([]);
    expect(addonSkillCapabilities(on, engineer, "appleIntelligence")).toEqual([]);
  });

  it("keeps the threat review skill out of the prompt of any turn that has Atomic's tools", () => {
    // With threat_scan mounted the skill reaches a model only inside a scan
    // result; without Atomic's tools it stays selectable by explicit request.
    expect(addonSkillCapabilities(on, { tier: "writing" }, "codex", { agentTools: true })).toEqual([]);
    expect(addonSkillCapabilities(on, engineer, "codex", { agentTools: true })).toEqual(["addon:ui-skills", "addon:impeccable"]);
    expect(addonSkillCapabilities(on, { tier: "writing" }, "codex", { agentTools: false })).toEqual(["addon:github-threat-recon"]);
    expect(addonTurn(on, engineer, "openai-compat", everything(), { local: true, fileTools: true, agentTools: true }).skillCapabilities).toEqual(["addon:ui-skills"]);
    expect(addonTurn(on, engineer, "openai-compat", everything(), { local: true, fileTools: true, agentTools: true }).applied).toContain("github-threat-recon");
  });

  it("runs the threat scan for every bot the add-on applies to, on every engine but Apple Intelligence", () => {
    expect(threatScanApplies(on, { tier: "writing" }, "codex")).toBe(true);
    expect(threatScanApplies(on, { tier: "routine" }, "openai-compat")).toBe(true);
    expect(threatScanApplies(on, { tier: "writing" }, "appleIntelligence")).toBe(false);
    expect(threatScanApplies(on, { tier: "writing", addons: { "github-threat-recon": "off" } }, "codex")).toBe(false);
    expect(threatScanApplies(() => false, { tier: "writing" }, "codex")).toBe(false);
    expect(threatScanApplies(() => false, { tier: "writing", addons: { "github-threat-recon": "on" } }, "codex")).toBe(true);
  });
});
