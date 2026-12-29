import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { addonById } from "../shared/addons.ts";
import { SERVER_ROOT } from "./proxy-paths.ts";
import { loadAddonSkillLibraries, loadSkillLibrary, skillLibraryRoot } from "./skill-addons.ts";
import { loadBundledSkills, renderSkillInstructions, selectBundledSkills } from "./skill-library.ts";

const ROOT = join(SERVER_ROOT, "..");
const LIBRARY = join(ROOT, "resources", "skills", "ui-library");
const UI = addonById("ui-skills");
const RECON = addonById("github-threat-recon");

describe("GitHub threat review skill", () => {
  const skills = loadBundledSkills(join(ROOT, "skills"));
  const recon = skills.find((skill) => skill.manifest.id === "github-threat-recon")!;

  it("ships in the bundled catalog behind its add-on's capability", () => {
    expect(recon.manifest.requiredCapabilities).toEqual([RECON.capability]);
    expect(recon.manifest.version).toBe(RECON.version);
    expect(recon.instructions).toContain("# GitHub Threat Reconnaissance");
    for (const reference of ["threat-taxonomy.md", "ai-targeted-attacks.md", "feature-extractor.md", "reconstruction-protocol.md", "report-template.md"]) {
      expect(existsSync(join(recon.directory, "references", reference)), reference).toBe(true);
    }
  });

  it("is selectable only by an explicit request for a threat review, and never without its capability", () => {
    // Only engines without Atomic's tools select it this way; the rest reach
    // it through threat_scan (server/threat-scan/tool.ts).
    for (const request of ["Please run a threat review of this MCP server", "/github-threat-recon https://github.com/a/b", "I want a deep threat review of npm:left-pad"]) {
      expect(selectBundledSkills(request, [RECON.capability], skills).map((skill) => skill.manifest.id), request).toContain("github-threat-recon");
      expect(selectBundledSkills(request, [], skills).map((skill) => skill.manifest.id), request).not.toContain("github-threat-recon");
    }
    // A plain "is it safe" goes to the scan first, not to 30 KB of method.
    for (const request of ["Is this safe to install? github.com/x/y", "check for backdoors in this package", "write a haiku about autumn"]) {
      expect(selectBundledSkills(request, [RECON.capability], skills).map((skill) => skill.manifest.id), request).not.toContain("github-threat-recon");
    }
  });

  it("carries no personal or machine-specific paths or secrets", () => {
    const text = [recon.instructions, ...["threat-taxonomy.md", "ai-targeted-attacks.md", "feature-extractor.md", "reconstruction-protocol.md", "report-template.md"]
      .map((file) => readFileSync(join(recon.directory, "references", file), "utf8"))].join("\n");
    expect(text).not.toMatch(/\/Users\/|erick|example\.invalid|ghp_[A-Za-z0-9]|sk-[A-Za-z0-9]{10}|AKIA[0-9A-Z]{12}/i);
  });
});

describe("UI design skills library", () => {
  const registry = JSON.parse(readFileSync(join(LIBRARY, "registry.json"), "utf8")) as { skills: Array<{ slug: string; verdict: string; license: { spdx: string; file: string | null }; default_enabled?: boolean; local_path: string }>; mirror: { commit: string } };
  const library = loadSkillLibrary(LIBRARY, UI.capability);

  it("vendors the 128 reviewed skills, text only, each with its license", () => {
    expect(registry.skills).toHaveLength(128);
    expect(new Set(registry.skills.map((skill) => skill.verdict))).toEqual(new Set(["INCLUDE", "INCLUDE-WITH-PATCH"]));
    expect(registry.mirror.commit).toMatch(/^[0-9a-f]{40}$/);
    for (const skill of registry.skills) {
      expect(existsSync(join(LIBRARY, skill.local_path)), skill.slug).toBe(true);
      expect(["MIT", "Apache-2.0"]).toContain(skill.license.spdx);
      if (skill.license.file) expect(existsSync(join(LIBRARY, skill.license.file)), skill.license.file).toBe(true);
    }
    expect(registry.skills.filter((skill) => skill.slug === "12-principles-of-animation")).toHaveLength(1);
    for (const file of ["VETTING.md", "EXCLUDED.md", "INDEX.md"]) expect(existsSync(join(LIBRARY, file)), file).toBe(true);
  });

  it("offers each skill by name only while the add-on applies", () => {
    expect(library).toHaveLength(128);
    for (const skill of library) {
      expect(skill.manifest.triggerTerms).toEqual([`/${skill.manifest.id}`]);
      expect(skill.manifest.requiredCapabilities).toEqual([UI.capability]);
    }
    expect(selectBundledSkills("please /improve-ui on the settings page", [UI.capability], library).map((skill) => skill.manifest.id)).toEqual(["improve-ui"]);
    expect(selectBundledSkills("please /improve-ui on the settings page", [], library)).toEqual([]);
    expect(selectBundledSkills("make the settings page nicer", [UI.capability], library)).toEqual([]);
  });

  it("keeps baseline-ui available but not default, with Chibitek's Liquid Glass override ahead of it", () => {
    const baseline = library.find((skill) => skill.manifest.id === "baseline-ui")!;
    expect(registry.skills.find((skill) => skill.slug === "baseline-ui")?.default_enabled).toBe(false);
    expect(baseline.instructions.startsWith("Chibitek policy for this skill:")).toBe(true);
    expect(baseline.instructions).toContain("no gradient ban");
    const rendered = renderSkillInstructions([baseline]);
    expect(rendered.indexOf("Chibitek policy")).toBeLessThan(rendered.indexOf("NEVER"));
    const index = readFileSync(join(LIBRARY, "INDEX.md"), "utf8");
    expect(index.indexOf("baseline-ui")).toBeGreaterThan(index.indexOf("Only when the person asks for it by name"));
  });

  it("never points a bot at the live ui-skills registry", () => {
    expect(library.map((skill) => skill.manifest.id)).not.toContain("ui-skills-root");
    for (const skill of library) expect(skill.instructions, skill.manifest.id).not.toMatch(/npx ui-skills|ui-skills\.com\/mcp/);
  });

  it("is found in the source tree and in a packaged app, and joins the catalog", () => {
    expect(skillLibraryRoot(UI, {})).toBe(LIBRARY);
    expect(skillLibraryRoot(RECON, {})).toBeNull();
    expect(loadAddonSkillLibraries({}).length).toBe(128);
  });
});
