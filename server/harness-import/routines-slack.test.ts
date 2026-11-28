import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { applyImport, buildPreview, convertForApp } from "./apply.ts";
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
const allOf = (result: ReturnType<typeof convertForApp>) => ({
  bots: result.report.bots.map((bot) => bot.key),
  skills: [],
  routines: result.report.routines.map((routine) => routine.key),
});

describe("routine schedules", () => {
  it("runs plain Grok Bot schedules in Eastern time, whatever this computer's zone is", () => {
    const zone = process.env.TZ;
    process.env.TZ = "Asia/Tokyo";
    try {
      const { result } = converted();
      const byKey = new Map((result.pkg.package.routines ?? []).map((routine) => [routine.key, routine.schedule]));
      expect(byKey.get("engineering-nightly-check")).toMatchObject({ expression: "30 22 * * *", timeZone: "America/New_York" });
      expect(byKey.get("chibi-weekday-digest")).toMatchObject({ timeZone: "America/New_York" });
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });
});

describe("Slack jobs", () => {
  it("become switched-off webhooks on their bot with the job as the prompt", async () => {
    const { result } = converted();
    const webhooks: Array<{ name: string; prompt: string; botId: string; enabled: false }> = [];
    const deps = fakeImportDeps({ createWebhook: (input) => (webhooks.push(input), { id: `webhook-${webhooks.length}` }) });
    const out = await applyImport(result, allOf(result), deps);
    expect(webhooks).toEqual([expect.objectContaining({ name: "Slack desk", botId: "bot-1", enabled: false })]);
    expect(webhooks[0]!.prompt).toContain("Draft a reply to the mention.");
    expect(webhooks[0]!.prompt).toContain("Slack mention in any channel");
    expect(out.created.playbooks).toBe(1);
    expect(out.needsAttention.playbookTriggers).toEqual(["Slack desk (Chibi): Slack mention in any channel"]);
  });

  it("are not created twice on re-import", async () => {
    const { root, result } = converted();
    const bots = result.report.bots.map((bot, index) => ({
      id: `bot-${index + 1}`,
      name: bot.name,
      section: "Grok Bot Fleet",
      installedPackage: { id: "grokbot-fleet-import", name: "", release: "", requiredApps: [], sourceRef: `grokbot:${bot.sourceId}` },
    }));
    const chibi = bots.find((bot) => bot.name === "Chibi")!;
    const listWebhooks = () => [{ id: "w1", botId: chibi.id, name: "Slack desk" }];
    let created = 0;
    const deps = fakeImportDeps({ bots: () => bots, listWebhooks, createWebhook: () => ({ id: `w${++created}` }) });
    expect(buildPreview(result, root, deps).routines.find((routine) => routine.kind === "playbook")!.alreadyImported).toBe(true);
    const out = await applyImport(result, allOf(result), deps);
    expect(created).toBe(0);
    expect(out.alreadyImported.playbooks).toBe(1);
  });

  it("are removed again when the import fails part way", async () => {
    const { result } = converted();
    const removed: string[] = [];
    const deps = fakeImportDeps({
      createRoutine: () => {
        throw new Error("routine store is down");
      },
      removeWebhook: (id) => removed.push(id),
    });
    await expect(applyImport(result, allOf(result), deps)).rejects.toThrow(/routine store is down/);
    expect(removed).toEqual(["webhook-1"]);
  });
});
