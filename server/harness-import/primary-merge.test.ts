// Grok Bot's Primary Bot ("main agent") moves INTO Chibi on import: Chibi is
// Atomic's only Primary Bot, so the old one's instructions, routines and
// skills land on Chibi, and its name and look are dropped.
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { CHIEF_OF_STAFF_AVATAR_URL, CHIEF_OF_STAFF_NAME } from "../../shared/chief-of-staff.ts";
import type { BotRecord } from "../store.ts";
import { applyImport, buildPreview, convertForApp } from "./apply.ts";
import { fakeImportDeps, IDS, makeGrokFixture } from "./test-fixtures.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

type Bot = Partial<BotRecord> & Pick<BotRecord, "id" | "name">;

function setup(mainAgent: Record<string, unknown> | null) {
  const root = makeGrokFixture();
  roots.push(root);
  if (mainAgent) writeFileSync(join(root, "agent-data/agents/main-agent.json"), JSON.stringify(mainAgent));
  const result = convertForApp(root);
  const bots: Bot[] = [{ id: "chibi", name: CHIEF_OF_STAFF_NAME, builtin: "chibi", chiefOfStaff: true, color: "teal", avatarUrl: CHIEF_OF_STAFF_AVATAR_URL, soul: "Built in." }];
  let created = 0;
  const installs: string[] = [];
  const routines: Array<{ botId: string; name: string }> = [];
  const deps = fakeImportDeps({
    bots: () => bots as BotRecord[],
    createBot: (profile) => {
      const bot = { id: `bot-${++created}`, name: profile.name ?? "", section: profile.section };
      bots.push(bot);
      return bot;
    },
    patchBot: (id, patch) => Object.assign(bots.find((bot) => bot.id === id)!, patch),
    installSkill: (botId, source) => (installs.push(`${botId}:${source}`), { name: source }),
  });
  const createRoutine = deps.createRoutine;
  deps.createRoutine = ((input: { botId: string; name: string }) => {
    routines.push({ botId: input.botId, name: input.name });
    return createRoutine(input as never);
  }) as typeof deps.createRoutine;
  const everything = {
    bots: result.report.bots.map((bot) => bot.key),
    skills: result.report.skills.map((skill) => skill.slug),
    routines: result.report.routines.map((routine) => routine.key),
  };
  return { root, result, bots, deps, everything, routines };
}

describe("Grok Bot's Primary Bot", () => {
  it("merges into Chibi: its instructions under its old name, no bot of its own, Chibi unchanged", async () => {
    const { root, result, bots, deps, everything } = setup({ mainAgentId: IDS.research });
    const research = result.report.bots.find((bot) => bot.sourceId === IDS.research)!;
    expect(research.primaryBot).toBe(true);
    expect(buildPreview(result, root, deps).bots.find((bot) => bot.key === research.key)).toMatchObject({ mergesInto: CHIEF_OF_STAFF_NAME });

    const out = await applyImport(result, everything, deps);
    expect(out.mergedPrimary).toBe(CHIEF_OF_STAFF_NAME);
    expect(out.created.bots.map((bot) => bot.name)).not.toContain("Research");
    const chibi = bots.find((bot) => bot.id === "chibi")!;
    expect(chibi.soul).toContain("## From Research");
    expect(chibi.soul).toContain("You research questions and cite sources.");
    // Chibi's name and look never change, whatever the import carried.
    expect(chibi).toMatchObject({ name: CHIEF_OF_STAFF_NAME, color: "teal", avatarUrl: CHIEF_OF_STAFF_AVATAR_URL });
    expect(bots.filter((bot) => bot.builtin === "chibi")).toHaveLength(1);
    // Nothing in the workspace is marked as another Primary Bot.
    expect(bots.some((bot) => "primaryBot" in bot || "mainAgent" in bot)).toBe(false);

    // A second import adds nothing twice.
    const once = chibi.soul;
    await applyImport(result, everything, deps);
    expect(bots.find((bot) => bot.id === "chibi")!.soul).toBe(once);
  });

  it("accepts either id field, and ignores a main agent that names no bot", () => {
    expect(setup({ agentId: IDS.engineering }).result.report.bots.find((bot) => bot.primaryBot)?.sourceId).toBe(IDS.engineering);
    expect(setup({ mainAgentId: "99999999-9999-4999-8999-999999999999" }).result.report.bots.some((bot) => bot.primaryBot)).toBe(false);
    expect(setup(null).result.report.bots.some((bot) => bot.primaryBot)).toBe(false);
  });

  it("leaves the Chief of Staff as it was when it is also the main agent", async () => {
    const { result, bots, deps, everything } = setup({ mainAgentId: IDS.chief });
    expect(result.report.bots.some((bot) => bot.primaryBot)).toBe(false);
    const out = await applyImport(result, everything, deps);
    expect(out.mergedChief).toBe(CHIEF_OF_STAFF_NAME);
    expect(out.mergedPrimary ?? null).toBeNull();
    expect(bots.find((bot) => bot.id === "chibi")!.name).toBe(CHIEF_OF_STAFF_NAME);
  });
});
