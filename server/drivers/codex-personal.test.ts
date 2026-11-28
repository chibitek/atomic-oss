import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { codexPersonalSetupOffArgs, codexPersonalSkillFiles } from "./codex-personal.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true }); });

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "omb-codex-personal-"));
  dirs.push(home);
  const skill = (...parts: string[]) => {
    mkdirSync(join(home, ...parts), { recursive: true });
    writeFileSync(join(home, ...parts, "SKILL.md"), "---\nname: s\ndescription: d\n---\n");
    return join(home, ...parts, "SKILL.md");
  };
  return { home, skill };
}

describe("codexPersonalSkillFiles", () => {
  it("lists personal skills under CODEX_HOME and ~/.agents, never the bundled .system ones", () => {
    const { home, skill } = fixture();
    const codexSkill = skill(".codex", "skills", "release-notes");
    skill(".codex", "skills", ".system", "imagegen");
    const agentsSkill = skill(".agents", "skills", "design-review");
    mkdirSync(join(home, ".agents", "skills", "no-manifest"));
    expect(codexPersonalSkillFiles({ HOME: home })).toEqual([codexSkill, agentsSkill]);
  });

  it("keeps ~/.agents/skills when the bot works in the home folder, where it is the project root", () => {
    const { home, skill } = fixture();
    const codexSkill = skill(".codex", "skills", "release-notes");
    skill(".agents", "skills", "bot-linked");
    expect(codexPersonalSkillFiles({ HOME: home }, home)).toEqual([codexSkill]);
  });

  it("reads nothing when the roots are missing", () => {
    const { home } = fixture();
    expect(codexPersonalSkillFiles({ HOME: home, CODEX_HOME: join(home, "missing") })).toEqual([]);
  });
});

describe("codexPersonalSetupOffArgs", () => {
  it("switches plugins off, and each personal skill off by path", () => {
    const { home, skill } = fixture();
    const file = skill(".agents", "skills", "design-review");
    expect(codexPersonalSetupOffArgs({ HOME: home, CODEX_HOME: join(home, "codex") })).toEqual([
      "-c", "features.plugins=false",
      "-c", `skills.config=[{ path = ${JSON.stringify(file)}, enabled = false }]`,
    ]);
    expect(codexPersonalSetupOffArgs({ HOME: join(home, "empty") })).toEqual(["-c", "features.plugins=false"]);
  });
});
