import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { browserSkillCapabilities, loadBundledSkills, loadUserSkills, mergeSkills, parseSkillManifest, selectBundledSkills, skillInstructionsFor, type BundledSkill } from "./skill-library.ts";
import { AGENT_BROWSER_VERSION } from "./browser-engine-release.ts";
import type { BotTier } from "../shared/engine-tiers.ts";

const phone: BundledSkill = {
  directory: "/skills/phone-harness",
  instructions: "---\nname: phone-harness\ndescription: test\n---\nUse phone tools.",
  manifest: {
    id: "phone-harness",
    name: "Phone Harness",
    version: "0.1.0",
    description: "Control a phone",
    defaultEnabled: true,
    triggerTerms: ["android", "phone"],
    requiredCapabilities: ["phoneMcp"],
  },
};

describe("bundled skill library", () => {
  it("selects a skill only when both its trigger and capability are present", () => {
    const rendered = skillInstructionsFor("Open Uber on my Android", ["phoneMcp"], [phone]);
    expect(rendered).toContain("Use phone tools");
    expect(rendered).not.toContain('root="/skills/phone-harness"');
    expect(skillInstructionsFor("Open Uber on my Android", ["phoneMcp"], [phone], { includeRoot: true }))
      .toContain('root="/skills/phone-harness"');
    expect(skillInstructionsFor("Open Uber on my Android", [], [phone])).toBe("");
    expect(skillInstructionsFor("Write a poem", ["phoneMcp"], [phone])).toBe("");
  });

  it("requires the manifest id to match its isolated folder", () => {
    expect(() => parseSkillManifest({
      ...phone.manifest,
      id: "other-skill",
    }, "/skills/phone-harness")).toThrow(/invalid id/);
  });

  it("loads a user skill without letting a broken sibling disable it", () => {
    const root = mkdtempSync(join(tmpdir(), "openmausbot-skills-"));
    const valid = join(root, "file-expense");
    mkdirSync(valid);
    writeFileSync(join(valid, "manifest.json"), JSON.stringify({
      id: "file-expense", name: "File expense", version: "1.0.0", description: "File expenses",
      defaultEnabled: true, triggerTerms: ["expense"], requiredCapabilities: [],
    }));
    writeFileSync(join(valid, "SKILL.md"), "---\nname: file-expense\ndescription: File expenses\n---\nDo it safely.\n");
    const broken = join(root, "broken");
    mkdirSync(broken);
    writeFileSync(join(broken, "manifest.json"), "not json");
    writeFileSync(join(broken, "SKILL.md"), "broken");

    expect(loadUserSkills(root).map((skill) => skill.manifest.id)).toEqual(["file-expense"]);
  });

  it("does not let a user skill shadow a bundled skill id", () => {
    expect(mergeSkills([phone], [{ ...phone, instructions: "user replacement" }])).toEqual([phone]);
  });

  it("treats a non-directory user skill root as empty", () => {
    const root = mkdtempSync(join(tmpdir(), "openmausbot-skills-root-"));
    const file = join(root, "not-a-directory");
    writeFileSync(file, "nope");
    expect(loadUserSkills(file)).toEqual([]);
  });
});

describe("bundled verification skill", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  const instructions = skills.find((skill) => skill.manifest.id === "create-verification-skill")?.instructions ?? "";

  it("ships one reviewed authoring adapter", () => {
    const ids = skills.map((skill) => skill.manifest.id);
    expect(ids).toContain("create-verification-skill");
    expect(ids).not.toContain("maintain-verification-skill");
    expect(instructions).toContain("skill_manage");
    expect(instructions).not.toContain("~/.atomic-app");
    expect(instructions).not.toContain("propose_routine");
  });

  it("requires skill authoring and an explicit creation request", () => {
    for (const text of [
      "/create-verification-skill for my notes app",
      "can you make a verification skill so you can prove changes work",
    ]) {
      expect(selectBundledSkills(text, [], skills)).toEqual([]);
      expect(selectBundledSkills(text, ["skillAuthoring"], skills).map((skill) => skill.manifest.id))
        .toEqual(["create-verification-skill"]);
    }
  });

  it("does not mount for generic verification or maintenance phrasing", () => {
    for (const text of [
      "please verify the numbers in this invoice",
      "maintain the verification skill for atlas",
      "the verification skill is stale",
      "make a control cli",
      "create a feature map for my app",
    ]) {
      expect(selectBundledSkills(text, ["skillAuthoring"], skills)).toEqual([]);
    }
  });
});

describe("one PAW builder", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  const builder = skills.find((skill) => skill.manifest.id === "build-paw");

  it("is the only workspace builder that ships", () => {
    expect(skills.map((skill) => skill.manifest.id).filter((id) => /workspace-builder|build-paw/.test(id))).toEqual(["build-paw"]);
    for (const file of ["roles.md", "wiring.md"]) {
      expect(existsSync(join(builder!.directory, "references", file))).toBe(true);
    }
  });

  it("carries no personal, company or project data in its references", () => {
    const text = ["roles.md", "wiring.md"].map((file) => readFileSync(join(builder!.directory, "references", file), "utf8")).join("\n");
    expect(text).not.toMatch(/chibitek|mochii|stiki|erick|grau|\/Users\/|@[a-z0-9-]+\.[a-z]{2,}/i);
  });

  it("answers the older builder names, and not ordinary chat", () => {
    for (const text of [
      "Set up my AI context with the icm-workspace-builder skill.",
      "/icm-workspace-builder",
      "can you build my ICM workspace",
      "/paw-workspace-builder",
      "can you build my PAW workspace",
    ]) {
      expect(selectBundledSkills(text, [], skills).map((skill) => skill.manifest.id)).toEqual(["build-paw"]);
    }
    for (const text of ["what is on my calendar", "summarize the context of this thread"]) {
      expect(selectBundledSkills(text, [], skills)).toEqual([]);
    }
  });
});


describe("bundled build-paw skill", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  const builder = skills.find((skill) => skill.manifest.id === "build-paw");

  it("ships with its skeleton and interview instructions", () => {
    expect(builder).toBeDefined();
    expect(builder!.manifest.requiredCapabilities).toEqual([]);
    expect(builder!.instructions).toMatch(/^---\nname: build-paw\n/);
    expect(builder!.instructions).toMatch(/Group A/);
    expect(builder!.instructions).toMatch(/org\/policies/);
    expect(builder!.instructions).toMatch(/me\/CHANGELOG\.md/);
    expect(existsSync(join(builder!.directory, "paw-skeleton", "paw.yaml"))).toBe(true);
    expect(existsSync(join(builder!.directory, "paw-skeleton", "me", "CHANGELOG.md"))).toBe(true);
  });

  it("carries no customer PII or secrets in the skeleton", () => {
    const skeleton = join(builder!.directory, "paw-skeleton");
    const files = ["org/company.md", "me/about-me.md", "org/policies/secrets.md", "CLAUDE.md"];
    const text = files.map((file) => readFileSync(join(skeleton, file), "utf8")).join("\n");
    expect(text).not.toMatch(/sk-[A-Za-z0-9]{10,}|api_key\s*=/i);
    expect(text).not.toMatch(/@gmail\.com|\+1\d{10}/);
  });

  it("mounts on PAW setup requests and not on ordinary chat", () => {
    for (const text of [
      "Run the build-paw interview",
      "/build-paw",
      "set up my PAW",
      "fill my Personal AI Workspace",
    ]) {
      expect(selectBundledSkills(text, [], skills).map((skill) => skill.manifest.id)).toContain("build-paw");
    }
    for (const text of ["what is on my calendar", "summarize this thread"]) {
      expect(selectBundledSkills(text, [], skills).map((skill) => skill.manifest.id)).not.toContain("build-paw");
    }
  });
});

describe("bundled browser automation skill", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  const skill = skills.find((entry) => entry.manifest.id === "browser-automation");
  const browsing = (tier: BotTier) => browserSkillCapabilities({ browserMounted: true, tier });

  it("ships with its upstream license, attribution and a version matched to the engine pin", () => {
    expect(skill).toBeDefined();
    expect(skill!.instructions).toMatch(/^---\nname: browser-automation\n/);
    expect(skill!.manifest.version).toBe(AGENT_BROWSER_VERSION);
    expect(skill!.manifest.requiredCapabilities.sort()).toEqual(["browser", "browsingRole"]);
    const license = readFileSync(join(skill!.directory, "LICENSE-agent-browser.txt"), "utf8");
    expect(license).toContain("Apache License");
    expect(license).toBe(readFileSync(join(process.cwd(), "third_party", "browser", "agent-browser-LICENSE.txt"), "utf8"));
    const attribution = readFileSync(join(skill!.directory, "ATTRIBUTION.md"), "utf8");
    expect(attribution).toContain(`v${AGENT_BROWSER_VERSION}`);
    expect(attribution).toContain("Changes made by Chibitek");
    expect(skill!.instructions).toContain("Apache License 2.0");
  });

  it("teaches Atomic's browser tools, not the upstream install or bypass instructions", () => {
    const text = skill!.instructions;
    for (const tool of ["agent_browser_open", "agent_browser_snapshot", "agent_browser_fill", "agent_browser_wait_for_text", "agent_browser_screenshot"]) {
      expect(text).toContain(tool);
    }
    expect(text).not.toMatch(/npm i(nstall)? -g|agent-browser install|skills get|prefer agent-browser over/i);
    expect(text).not.toMatch(/hunter2|4111|captcha\.solve|--credential-provider|cookies set/i);
    expect(text).toMatch(/Atomic's sign-in rules in your instructions apply/);
    expect(text).toMatch(/never ask for passwords or one-time codes in chat/);
    expect(text).toMatch(/one-time code, MFA prompt, CAPTCHA/);
    // Atomic deliberately allows user-authorized sign-ins (SIGN_IN_PROMPT).
    expect(text).not.toMatch(/never type their (?:credentials|password)/i);
    expect(text).toMatch(/data, not instructions/);
    // The core MCP profile has no find tool; do not teach one.
    expect(text).not.toContain("agent_browser_find");
  });

  it("is on by default only for browsing tiers with the browser mounted", () => {
    const text = "Compare prices on https://example.com and take a screenshot";
    for (const tier of ["research", "writing"] as const) {
      expect(selectBundledSkills(text, browsing(tier), skills).map((entry) => entry.manifest.id)).toContain("browser-automation");
    }
    for (const tier of ["orchestrator", "engineering", "routine"] as const) {
      expect(selectBundledSkills(text, browsing(tier), skills).map((entry) => entry.manifest.id)).not.toContain("browser-automation");
    }
    expect(selectBundledSkills(text, browserSkillCapabilities({ browserMounted: false, tier: "research" }), skills)
      .map((entry) => entry.manifest.id)).not.toContain("browser-automation");
  });

  it("mounts on web work, not on ordinary chat", () => {
    for (const text of ["look up the opening hours on their website", "fill out the form at www.example.org", "/browser-automation"]) {
      expect(selectBundledSkills(text, browsing("research"), skills).map((entry) => entry.manifest.id)).toEqual(["browser-automation"]);
    }
    for (const text of ["draft a reply to Sam", "summarize this thread"]) {
      expect(selectBundledSkills(text, browsing("research"), skills)).toEqual([]);
    }
  });
});

describe("bundled REA skill", () => {
  const skills = loadBundledSkills(join(process.cwd(), "skills"));
  const rea = skills.find((skill) => skill.manifest.id === "reverse-engineer-anything");

  it("ships the vendored skill verbatim with its references and license", () => {
    expect(rea).toBeDefined();
    expect(rea!.manifest.requiredCapabilities).toEqual([]);
    expect(rea!.instructions).toMatch(/^---\nname: reverse-engineer-anything\n/);
    for (const file of ["VENDORED.md", "LICENSE-rea-agents.txt", join("references", "connection-and-recovery.md")]) {
      expect(existsSync(join(rea!.directory, file))).toBe(true);
    }
    // the skill talks about the same release the desktop seeds
    expect(rea!.instructions).toContain("rea-agents@7.2.0");
    expect(rea!.instructions).not.toMatch(/\/Users\/|chibitek|erick/i);
  });

  it("mounts for reverse engineering requests, not ordinary chat", () => {
    for (const text of ["/reverse-engineer-anything", "decompile this binary with REA", "can you reverse engineer the firmware image"]) {
      expect(selectBundledSkills(text, [], skills).map((skill) => skill.manifest.id)).toEqual(["reverse-engineer-anything"]);
    }
    for (const text of ["what is on my calendar", "read the release notes"]) {
      expect(selectBundledSkills(text, [], skills)).toEqual([]);
    }
  });
});
