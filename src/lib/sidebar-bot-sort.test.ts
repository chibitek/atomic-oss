import { describe, expect, it } from "vitest";
import {
  SIDEBAR_BOT_SORT_KEY,
  botRecency,
  compareSidebarNames,
  loadSidebarBotSort,
  parseSidebarBotSort,
  saveSidebarBotSort,
  sortPinnedEntries,
  sortSidebarBots,
  sortSidebarGroups,
  sortSidebarItems,
} from "./sidebar-bot-sort";
import { partitionSidebarBots } from "./sidebar-layout";

const bot = (id: string, name: string, updatedAt?: number, extra: Record<string, unknown> = {}) => ({
  id,
  name,
  threadId: id + "-t",
  tasks: updatedAt === undefined ? [] : [{ threadId: id + "-t", createdAt: 1, updatedAt }],
  ...extra,
});
const names = (items: Array<{ name?: string }>) => items.map((item) => item.name);

describe("sidebar bot sorting", () => {
  it("keeps the stored order under Manual", () => {
    const bots = [bot("c", "Charlie", 5), bot("a", "alpha", 9), bot("b", "Bravo", 1)];
    expect(names(sortSidebarBots(bots, "manual"))).toEqual(["Charlie", "alpha", "Bravo"]);
  });

  it("sorts Recent by newest activity first", () => {
    const bots = [bot("a", "Alpha", 10), bot("b", "Bravo", 30), bot("c", "Charlie", 20)];
    expect(names(sortSidebarBots(bots, "recent"))).toEqual(["Bravo", "Charlie", "Alpha"]);
  });

  it("breaks Recent ties and missing stamps alphabetically, then by stored order", () => {
    const bots = [
      bot("x", "zed", 50),
      bot("n1", "NoStamp"),
      bot("t1", "delta", 50),
      bot("n2", "apple"),
      { id: "n3", name: "apple", threadId: "n3", tasks: [{ threadId: "n3", createdAt: Number.NaN }] },
    ];
    expect(sortSidebarBots(bots, "recent").map((item) => item.id)).toEqual(["t1", "x", "n2", "n3", "n1"]);
  });

  it("uses the newest thread, ignores routine runs, and falls back to createdAt", () => {
    expect(botRecency({ tasks: [
      { threadId: "a", createdAt: 5, updatedAt: 8 },
      { threadId: "b", createdAt: 40 },
      { threadId: "c", createdAt: 1, updatedAt: 99, routineRunId: "r" },
    ] })).toBe(40);
    expect(botRecency({ createdAt: 7, tasks: [] })).toBe(7);
    expect(botRecency({})).toBe(0);
  });

  it("sorts Alphabetical A-Z regardless of case and accents, keeping equal names stable", () => {
    const bots = [bot("1", "charlie"), bot("2", "Bravo"), bot("3", "álpha"), bot("4", "bravo"), bot("5", "Bot 10"), bot("6", "Bot 2")];
    expect(sortSidebarBots(bots, "alphabetical").map((item) => item.id)).toEqual(["3", "6", "5", "2", "4", "1"]);
    expect(compareSidebarNames("A", "a")).toBe(0);
  });

  it("keeps Chibi first and, when asked, a Chief of Staff in its slot", () => {
    const bots = [bot("c", "Zeta chief", 1, { chiefOfStaff: true }), bot("b", "Beta", 2), bot("a", "Alpha", 3)];
    expect(names(sortSidebarBots(bots, "alphabetical", { keepChiefs: true }))).toEqual(["Zeta chief", "Alpha", "Beta"]);
    const pinned = [
      { kind: "room" as const, id: "r", group: { name: "Room", createdAt: 50 } },
      { kind: "bot" as const, id: "chibi", bot: { name: "Chibi", builtin: "chibi" } },
      { kind: "bot" as const, id: "a", bot: { name: "Alpha", tasks: [{ threadId: "a", createdAt: 90 }] } },
    ];
    expect(sortPinnedEntries(pinned, "manual").map((entry) => entry.id)).toEqual(["r", "chibi", "a"]);
    expect(sortPinnedEntries(pinned, "alphabetical").map((entry) => entry.id)).toEqual(["chibi", "a", "r"]);
    expect(sortPinnedEntries(pinned, "recent").map((entry) => entry.id)).toEqual(["chibi", "a", "r"]);
  });

  it("sorts inside each Teams section and keeps pinned bots in their pin section", () => {
    const bots = [
      bot("p1", "Pin old", 1, { pinned: true, pinnedAt: 1 }),
      bot("p2", "Pin new", 9, { pinned: true, pinnedAt: 2 }),
      bot("w1", "Yankee", 3, { section: "Work" }),
      bot("w2", "bravo", 8, { section: "Work" }),
      bot("g1", "delta", 2),
      bot("g2", "Alpha", 7),
    ];
    const parts = partitionSidebarBots(bots);
    expect(names(sortSidebarBots(parts.pinnedBots, "recent"))).toEqual(["Pin new", "Pin old"]);
    expect(names(sortSidebarBots(parts.pinnedBots, "manual"))).toEqual(["Pin old", "Pin new"]);
    expect(names(sortSidebarBots(parts.sectionedBots, "alphabetical"))).toEqual(["bravo", "Yankee"]);
    expect(names(sortSidebarBots(parts.unsectionedBots, "recent"))).toEqual(["Alpha", "delta"]);
  });

  it("sorts group chats the same way", () => {
    const groups = [{ name: "Ops", createdAt: 1 }, { name: "design", createdAt: 5 }];
    expect(names(sortSidebarGroups(groups, "alphabetical"))).toEqual(["design", "Ops"]);
    expect(names(sortSidebarGroups(groups, "recent"))).toEqual(["design", "Ops"]);
    expect(names(sortSidebarGroups(groups, "manual"))).toEqual(["Ops", "design"]);
  });

  it("does not mutate its input", () => {
    const bots = [bot("b", "B", 1), bot("a", "A", 2)];
    sortSidebarItems(bots, "alphabetical", { name: (b) => b.name, recency: botRecency });
    expect(names(bots)).toEqual(["B", "A"]);
  });
});

describe("sidebar bot sort preference", () => {
  it("defaults to Manual and rejects unknown values", () => {
    expect(parseSidebarBotSort(null)).toBe("manual");
    expect(parseSidebarBotSort("newest")).toBe("manual");
    expect(parseSidebarBotSort("recent")).toBe("recent");
    expect(parseSidebarBotSort("alphabetical")).toBe("alphabetical");
  });

  it("round-trips through storage and tolerates blocked storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    saveSidebarBotSort("alphabetical", storage);
    expect(store.get(SIDEBAR_BOT_SORT_KEY)).toBe("alphabetical");
    expect(loadSidebarBotSort(storage)).toBe("alphabetical");
    expect(loadSidebarBotSort({ getItem: () => { throw new Error("blocked"); } })).toBe("manual");
    expect(() => saveSidebarBotSort("recent", { setItem: () => { throw new Error("blocked"); } })).not.toThrow();
  });
});
