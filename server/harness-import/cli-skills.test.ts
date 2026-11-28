import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { BotRecord } from "../store.ts";
import { CLI_SKILLS_ADAPTER, convertSourceForApp } from "./adapters.ts";
import { applyImport, buildPreview } from "./apply.ts";
import { checkCliSkillsFolder, detectCliSkills, readCliSkills } from "./cli-skills.ts";
import { FAKE, fakeImportDeps } from "./test-fixtures.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const skill = (name: string, body = "Do the thing.") => `---\nname: ${name}\ndescription: ${name} does the thing.\n---\n\n${body}\n`;

/** A fake home folder with the same skill in two tools, plus one per other tool. */
function home() {
  const root = mkdtempSync(join(tmpdir(), "cli-skills-"));
  roots.push(root);
  const put = (path: string, content: string) => {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  put(".claude/skills/deploy/SKILL.md", skill("deploy"));
  put(".agents/skills/deploy/SKILL.md", skill("deploy"));
  put(".codex/skills/review/SKILL.md", skill("review"));
  put(".gemini/skills/brief/SKILL.md", skill("brief"));
  put(".gemini/skills/brief/references/style.md", "Short sentences.");
  put(".grok/skills/deploy/SKILL.md", skill("deploy", "A different deploy."));
  put(".claude/skills/leaky/SKILL.md", skill("leaky", `Use ${FAKE["github-token"]} to push.`));
  put(".claude/skills/no-description/SKILL.md", "# Nope\n");
  put(".claude/skills/leaky/.env", "SECRET=x");
  return root;
}

describe("skills from command-line tools", () => {
  it("reads every tool's skills once, with their reference files", () => {
    const root = home();
    const source = readCliSkills(root);
    expect(source.bots).toEqual([]);
    expect(source.skills.map((entry) => [entry.slug, entry.sourcePath])).toEqual([
      ["deploy", ".claude/skills/deploy"],
      ["leaky", ".claude/skills/leaky"],
      ["no-description", ".claude/skills/no-description"],
      ["review", ".codex/skills/review"],
      ["deploy-copy-4", ".agents/skills/deploy"],
      ["brief", ".gemini/skills/brief"],
    ]);
    expect(source.skills.find((entry) => entry.slug === "brief")!.files.map((file) => file.file)).toEqual(["SKILL.md", "references/style.md"]);
    expect(detectCliSkills(root)).toEqual([{ root, skills: 6 }]);
    expect(detectCliSkills(mkdtempSync(join(tmpdir(), "empty-")))).toEqual([]);
  });

  it("accepts a home folder or a plain folder of skills, and nothing else", () => {
    const root = home();
    expect(checkCliSkillsFolder(root)).toEqual({ ok: true, root });
    expect(checkCliSkillsFolder(join(root, ".codex/skills"))).toEqual({ ok: true, root: join(root, ".codex/skills") });
    expect(checkCliSkillsFolder(join(root, ".codex")).ok).toBe(false);
    expect(checkCliSkillsFolder("")).toMatchObject({ code: "path_required" });
    expect(checkCliSkillsFolder("relative")).toMatchObject({ code: "not_absolute" });
    expect(checkCliSkillsFolder(join(root, ".codex/skills/review/SKILL.md"))).toMatchObject({ code: "not_folder" });
  });

  it("offers the exact copy unticked, masks the secret, drops the skill with no description", () => {
    const result = convertSourceForApp(CLI_SKILLS_ADAPTER, home());
    const bySlug = new Map(result.report.skills.map((entry) => [entry.slug, entry]));
    expect([...bySlug.keys()].sort()).toEqual(["brief", "deploy", "deploy-copy-4", "leaky", "review"]);
    expect(bySlug.get("deploy-copy-4")!.offered).toMatch(/copy/i);
    expect(bySlug.get("deploy")!.offered).toBeUndefined();
    expect(result.skillFiles.find((entry) => entry.slug === "leaky")!.files.map((file) => file.content).join("")).not.toContain(FAKE["github-token"]);
    expect(result.report.dropped.map((entry) => entry.name)).toContain("no-description");
  });

  it("lands every skill on Chibi, with its tool folder as provenance", async () => {
    const root = home();
    const result = convertSourceForApp(CLI_SKILLS_ADAPTER, root);
    const bots = [{ id: "chibi-hq", name: "Chibi", chiefOfStaff: true, builtin: "chibi", soul: "You are Chibi." }] as BotRecord[];
    const installed: Array<{ botId: string; source: string }> = [];
    const deps = fakeImportDeps({
      bots: () => bots,
      listSkills: () => installed.map((entry) => ({ name: entry.source.split("/").pop()! })),
      installSkill: (botId, source) => {
        installed.push({ botId, source });
        return { name: source.split("/").pop()! };
      },
    });

    const preview = buildPreview(result, root, deps);
    expect(preview.bots).toEqual([]);
    expect(preview.skills.map((entry) => entry.owners)).toEqual(preview.skills.map(() => ["Chibi"]));
    expect(preview.skills.every((entry) => !entry.alreadyImported)).toBe(true);

    const out = await applyImport(result, { bots: [], skills: ["deploy", "review"], routines: [], rooms: [], engines: {}, memory: false, skillsOn: false, history: false }, deps);
    expect(installed).toEqual([
      { botId: "chibi-hq", source: "cli-skills:.claude/skills/deploy" },
      { botId: "chibi-hq", source: "cli-skills:.codex/skills/review" },
    ]);
    expect(out.skipped.filter((entry) => entry.kind === "skill")).toEqual([]);

    const again = buildPreview(result, root, deps);
    expect(again.skills.filter((entry) => entry.alreadyImported).map((entry) => entry.slug).sort()).toEqual(["deploy", "review"]);
  });

  it("skips skills when the workspace has no Chibi", async () => {
    const root = home();
    const result = convertSourceForApp(CLI_SKILLS_ADAPTER, root);
    const out = await applyImport(result, { bots: [], skills: ["deploy"], routines: [], rooms: [], engines: {}, memory: false, skillsOn: false, history: false }, fakeImportDeps());
    expect(out.skipped).toEqual([{ kind: "skill", name: "deploy", reason: "None of the bots that use it were selected" }]);
  });
});
