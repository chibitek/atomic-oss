import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import type { BotRecord } from "../store.ts";
import { applyImport, buildPreview, convertForApp, MERGED_CHIEF_HEADING } from "./apply.ts";
import { fakeImportDeps, makeGrokFixture } from "./test-fixtures.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const converted = () => {
  const root = makeGrokFixture();
  roots.push(root);
  return { root, result: convertForApp(root) };
};

type Bot = Partial<BotRecord> & Pick<BotRecord, "id" | "name">;

/** A workspace that already has Chibi, the Chief of Staff of Atomic HQ. */
function workspace(extra: Bot[] = []) {
  const bots: Bot[] = [
    { id: "chibi-hq", name: "Chibi", section: "Atomic HQ", chiefOfStaff: true, soul: "You are Chibi, Chibitek's orchestrator.", installedPackage: { id: "chibitek-atomic-team", name: "Atomic Team", release: "1.0.0", requiredApps: [] } },
    ...extra,
  ];
  const skillsOn: string[] = [];
  const installs: string[] = [];
  let created = 0;
  const deps = fakeImportDeps({
    bots: () => bots as BotRecord[],
    createBot: (profile) => {
      const bot = { id: `bot-${++created}`, name: profile.name ?? "", section: profile.section };
      bots.push(bot);
      return bot;
    },
    patchBot: (id, patch) => Object.assign(bots.find((bot) => bot.id === id)!, patch),
    installSkill: (botId, source) => (installs.push(`${botId}:${source}`), { name: source }),
    enableSkill: (botId, name) => (skillsOn.push(`${botId}:${name}`), { name }),
  });
  return { bots, deps, skillsOn, installs };
}

const everything = (result: ReturnType<typeof convertForApp>) => ({
  bots: result.report.bots.map((bot) => bot.key),
  skills: result.report.skills.map((skill) => skill.slug),
  routines: result.report.routines.map((routine) => routine.key),
});

describe("merging the Grok Bot Chief of Staff into Chibi", () => {
  it("adds its persona to the existing Chibi and lets Chibi coordinate the imported team", async () => {
    const { root, result } = converted();
    const { bots, deps, installs } = workspace();
    const preview = buildPreview(result, root, deps);
    expect(preview.bots.find((bot) => bot.chiefOfStaff)).toMatchObject({ mergesInto: "Chibi", alreadyImported: false });

    const out = await applyImport(result, everything(result), deps);
    expect(out.mergedChief).toBe("Chibi");
    expect(bots.filter((bot) => bot.name.startsWith("Chibi"))).toHaveLength(1);
    const chibi = bots.find((bot) => bot.id === "chibi-hq")!;
    expect(chibi.soul).toMatch(/^You are Chibi, Chibitek's orchestrator\.\n\n## From Grok Bot\n\n/);
    expect(chibi.soul).toContain("You coordinate the fleet.");
    expect(chibi.managedSections).toEqual(["Grok Bot Fleet"]);
    expect(chibi.section).toBe("Atomic HQ");
    // The Chief's jobs and unclaimed skills land on the existing Chibi.
    expect(installs.some((entry) => entry.startsWith("chibi-hq:"))).toBe(true);
    expect(out.created.bots.map((bot) => bot.name)).not.toContain("Chibi");
  });

  it("does not merge twice on re-import", async () => {
    const { root, result } = converted();
    const { bots, deps } = workspace();
    await applyImport(result, everything(result), deps);
    const once = bots.find((bot) => bot.id === "chibi-hq")!.soul;
    const again = buildPreview(result, root, deps).bots.find((bot) => bot.chiefOfStaff)!;
    expect(again).toMatchObject({ alreadyImported: true, mergesInto: null });
    const out = await applyImport(result, everything(result), deps);
    expect(bots.find((bot) => bot.id === "chibi-hq")!.soul).toBe(once);
    expect(once!.split(MERGED_CHIEF_HEADING)).toHaveLength(2);
    expect(out.mergedChief).toBeNull();
    expect(out.created.bots).toEqual([]);
  });

  it("creates its own Chief when there is no single Chibi to merge into", async () => {
    const { result } = converted();
    const { bots, deps } = workspace([{ id: "chibi-2", name: "Chibi", section: "Labs", chiefOfStaff: true }]);
    const out = await applyImport(result, everything(result), deps);
    expect(out.mergedChief).toBeNull();
    expect(out.created.bots.map((bot) => bot.name)).toEqual(expect.arrayContaining([expect.stringMatching(/^Chibi/)]));
    expect(bots.find((bot) => bot.id === "chibi-hq")!.soul).not.toContain(MERGED_CHIEF_HEADING);
  });

  it("merges into the built-in Chibi even when another Chief is also named Chibi", async () => {
    const { result } = converted();
    const { bots, deps } = workspace([{ id: "builtin", name: "Chibi", chiefOfStaff: true, builtin: "chibi", soul: "Built in." }]);
    const out = await applyImport(result, everything(result), deps);
    expect(out.mergedChief).toBe("Chibi");
    expect(bots.find((bot) => bot.id === "builtin")!.soul).toContain(MERGED_CHIEF_HEADING);
    expect(bots.find((bot) => bot.id === "chibi-hq")!.soul).not.toContain(MERGED_CHIEF_HEADING);
    expect(out.created.bots.map((bot) => bot.name)).not.toContain("Chibi");
  });

  it("puts Chibi back as it was when the import fails", async () => {
    const { result } = converted();
    const { bots, deps } = workspace();
    deps.createRoutine = () => {
      throw new Error("routine store is down");
    };
    await expect(applyImport(result, everything(result), deps)).rejects.toThrow(/routine store is down/);
    const chibi = bots.find((bot) => bot.id === "chibi-hq")!;
    expect(chibi.soul).toBe("You are Chibi, Chibitek's orchestrator.");
    expect(chibi.managedSections).toBeUndefined();
  });
});

describe("switching skills on", () => {
  it("is off unless asked, and on for every installed skill when asked", async () => {
    const off = workspace();
    const { result } = converted();
    const quiet = await applyImport(result, everything(result), off.deps);
    expect(off.skillsOn).toEqual([]);
    expect(quiet.needsAttention.skillsOff).toBe(quiet.created.skills);

    const on = workspace();
    const second = converted().result;
    const loud = await applyImport(second, { ...everything(second), skillsOn: true }, on.deps);
    expect(on.skillsOn).toHaveLength(loud.created.skills);
    expect(loud.needsAttention.skillsOff).toBe(0);
  });
});
