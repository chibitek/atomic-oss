import { describe, expect, it } from "vitest";

import { DEFAULT_LANDING_BOT, defaultLandingBot, defaultLandingBotId, landingBotFirst, landingChief } from "./default-bot";

const roster = [
  { id: "claude-personal", name: "Claude (Personal)" },
  { id: "qwen", name: "Qwen" },
  { id: "morpheus", name: "Morpheus", personal: true },
  { id: "team-chief", name: "Atomic Lead", chiefOfStaff: true, section: "Atomic Team" },
  { id: "cos-hidden", name: "CoS", hidden: true },
  { id: "chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true },
];

describe("defaultLandingBot", () => {
  it("lands on the Primary Bot flag even when it is last in the roster", () => {
    expect(defaultLandingBot(roster)?.id).toBe("chibi");
  });

  it("uses the workspace Chief of Staff flag when there is no built-in, never a team chief", () => {
    const bots = [
      { id: "a", name: "A" },
      { id: "team-chief", name: "Team", chiefOfStaff: true, section: "Sales" },
      { id: "general-chief", name: "Lead", chiefOfStaff: true },
    ];
    expect(defaultLandingBot(bots)?.id).toBe("general-chief");
  });

  it("matches the configured Chief of Staff by id before name", () => {
    const bots = [
      { id: "a", name: "A" },
      { id: "x", name: "Chief of Staff" },
      { id: DEFAULT_LANDING_BOT.ids[0]!, name: "Renamed" },
    ];
    expect(defaultLandingBot(bots)?.id).toBe(DEFAULT_LANDING_BOT.ids[0]);
    expect(defaultLandingBot(bots.slice(0, 2))?.id).toBe("x");
  });

  it("takes a preference from config instead of the default", () => {
    const bots = [{ id: "a", name: "A" }, { id: "b", name: "Boss" }];
    expect(defaultLandingBot(bots, { ids: [], names: ["Boss"] })?.id).toBe("b");
  });

  it("skips hidden bots for the Chief of Staff matches", () => {
    const bots = [{ id: "a", name: "A" }, { id: "cos", name: "Chief of Staff", hidden: true }];
    expect(landingChief(bots)).toBeUndefined();
  });

  it("falls back to the old first-bot behavior when no Chief of Staff is present", () => {
    const bots = [{ id: "first", name: "Claude (Personal)" }, { id: "second", name: "Qwen" }];
    expect(defaultLandingBot(bots)?.id).toBe("first");
    expect(defaultLandingBotId([])).toBe("");
  });

  it("puts the landing bot first for the New conversation picker", () => {
    expect(landingBotFirst(roster).map((bot) => bot.id)).toEqual(["chibi", "claude-personal", "qwen", "morpheus", "team-chief", "cos-hidden"]);
    const plain = [{ id: "a", name: "A" }, { id: "b", name: "B" }];
    expect(landingBotFirst(plain)).toEqual(plain);
  });
});

describe("New conversation picker", () => {
  it("offers the Chief of Staff first, so Enter on an empty search opens it", async () => {
    const { composeTargets } = await import("../components/SidebarComposeMenu");
    const bots = roster.map((bot) => ({ threadId: `${bot.id}-t`, title: "", ...bot })) as unknown as Parameters<typeof composeTargets>[0];
    expect(composeTargets(bots, [], "").bots[0]?.id).toBe("chibi");
    expect(composeTargets(bots, [], "qw").bots.map((bot) => bot.id)).toEqual(["qwen"]);
  });
});
