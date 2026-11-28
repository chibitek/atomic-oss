import { describe, expect, it } from "vitest";

import { createSummaryScheduler, needsSummary, summaryBasis, summaryFromLlm, summaryPrompt, type SummaryBot } from "./bot-summary.ts";
import type { TitleRoute } from "./thread-title.ts";

const ready: TitleRoute = { onDevice: { generateText: async () => "" } };

function harness(bots: SummaryBot[], answer: (bot: SummaryBot) => string | null, route: TitleRoute = ready) {
  const asked: string[] = [];
  const clock = { now: 1_000 };
  const scheduler = createSummaryScheduler({
    bots: () => bots,
    bot: (id) => bots.find((bot) => bot.id === id),
    route: () => route,
    save: (botId, summary, basis, force) => {
      const bot = bots.find((candidate) => candidate.id === botId)!;
      if (bot.summaryEdited && !force) return;
      Object.assign(bot, { summary, summaryBasis: basis, summaryEdited: undefined });
    },
    generate: async (_route, bot) => {
      asked.push(bot.id);
      return answer(bot);
    },
    sleep: async () => undefined,
    now: () => clock.now,
    retryMs: 60_000,
  });
  return { scheduler, asked, clock };
}

const profile = (id: string, extra: Partial<SummaryBot> = {}): SummaryBot => ({
  id, name: id, title: "Engineer", description: "#### One job\n- Builds and reviews code.", soul: "", ...extra,
});

describe("bot summaries", () => {
  it("backfills only bots that lack a summary", async () => {
    const done = profile("done");
    Object.assign(done, { summary: "Writes and reviews your code.", summaryBasis: summaryBasis(done) });
    const bots = [profile("fresh"), done];
    const { scheduler, asked } = harness(bots, () => "Builds and reviews code in your repositories.");
    await scheduler.sweep();
    expect(asked).toEqual(["fresh"]);
    expect(bots[0]!.summary).toBe("Builds and reviews code in your repositories.");
    expect(needsSummary(bots[0]!)).toBe(false);
  });

  it("writes a new summary when the profile changes", async () => {
    const bots = [profile("eng")];
    const { scheduler, asked } = harness(bots, (bot) => `Helps with ${bot.description.length} characters of work.`);
    await scheduler.sweep();
    bots[0]!.soul = "Also deploys apps.";
    expect(needsSummary(bots[0]!)).toBe(true);
    await scheduler.sweep();
    expect(asked).toEqual(["eng", "eng"]);
  });

  it("never overwrites a summary the person wrote", async () => {
    const bots = [profile("eng", { summary: "My own words about this bot.", summaryEdited: true, soul: "changed" })];
    const { scheduler, asked } = harness(bots, () => "Generated words about this bot.");
    await scheduler.sweep();
    expect(asked).toEqual([]);
    expect(bots[0]!.summary).toBe("My own words about this bot.");
  });

  it("replaces a person's summary only when asked to regenerate", async () => {
    const bots = [profile("eng", { summary: "My own words about this bot.", summaryEdited: true })];
    const { scheduler } = harness(bots, () => "Builds and reviews code for you.");
    expect(await scheduler.regenerate("eng")).toBe("Builds and reviews code for you.");
    expect(bots[0]).toMatchObject({ summary: "Builds and reviews code for you.", summaryEdited: undefined });
  });

  it("waits before retrying a bot it could not summarize", async () => {
    const bots = [profile("eng")];
    let reply: string | null = null;
    const { scheduler, asked, clock } = harness(bots, () => reply);
    await scheduler.sweep();
    await scheduler.sweep();
    expect(asked).toEqual(["eng"]);
    clock.now += 60_000;
    reply = "Builds and reviews code for you.";
    await scheduler.sweep();
    expect(asked).toEqual(["eng", "eng"]);
    expect(bots[0]!.summary).toBe("Builds and reviews code for you.");
  });

  it("does nothing without a summary engine", async () => {
    const bots = [profile("eng")];
    const { scheduler, asked } = harness(bots, () => "Builds and reviews code.", { onDevice: null, fallback: null });
    await scheduler.sweep();
    expect(asked).toEqual([]);
    expect(await scheduler.regenerate("eng")).toBeNull();
    expect(bots[0]!.summary).toBeUndefined();
  });

  it("keeps generated text plain and short", () => {
    expect(summaryFromLlm("## About\n- **Plans** your trips and books hotels.")).toBe("Plans your trips and books hotels.");
    expect(summaryFromLlm("Too short")).toBeNull();
    expect(summaryPrompt(profile("eng"))).toContain("Leave out its rules");
  });
});
