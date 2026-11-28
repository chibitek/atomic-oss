import { describe, expect, it } from "vitest";

import { conversationMatches, recentConversations, type RecentBot, type RecentGroup } from "./recent-conversations";

const bot = (overrides: Partial<RecentBot> = {}): RecentBot => ({
  id: "atlas", name: "Atlas", threadId: "a1", ...overrides,
});
const room = (overrides: Partial<RecentGroup> = {}): RecentGroup => ({
  id: "launch", name: "Launch", threadId: "r1", createdAt: 1, unread: false, ...overrides,
});

describe("recentConversations", () => {
  it("lists one row per bot and room, ordered by the newest activity across its threads", () => {
    const rows = recentConversations({
      bots: [
        bot({ tasks: [
          { threadId: "a1", title: "Budget", createdAt: 1, updatedAt: 10 },
          { threadId: "a2", title: "Hiring", createdAt: 2, updatedAt: 30 },
        ] }),
        bot({ id: "scout", name: "Scout", threadId: "s1", tasks: [{ threadId: "s1", title: "Scan", createdAt: 5 }] }),
      ],
      groups: [room({ tasks: [
        { threadId: "r1", title: "Kickoff", createdAt: 1, updatedAt: 20 },
        { threadId: "r2", title: "Retro", createdAt: 4 },
      ] })],
    });
    expect(rows.map((row) => row.key)).toEqual(["bot:atlas", "room:launch", "bot:scout"]);
    expect(rows[0]).toMatchObject({ threadId: "a2", title: "Hiring", updatedAt: 30, active: false });
    expect(rows[1]).toMatchObject({ kind: "room", ownerName: "Launch", threadId: "r1", active: true });
    expect(rows[2].updatedAt).toBe(5);
  });

  it("keeps equal stamps in input order", () => {
    const rows = recentConversations({
      bots: [bot({ id: "b", name: "B", threadId: "b1", tasks: [{ threadId: "b1", title: "x", updatedAt: 5 }] }),
        bot({ id: "c", name: "C", threadId: "c1", tasks: [{ threadId: "c1", title: "y", updatedAt: 5 }] })],
      groups: [],
    });
    expect(rows.map((row) => row.ownerId)).toEqual(["b", "c"]);
  });

  it("takes the preview from the newest thread and falls back to its title", () => {
    const [withPreview] = recentConversations({
      bots: [bot({ tasks: [
        { threadId: "a1", title: "Budget", updatedAt: 1, lastPreview: "Older words", lastRole: "bot" },
        { threadId: "a2", title: "Hiring", updatedAt: 2, lastPreview: "Sent the numbers", lastRole: "user" },
      ] })],
      groups: [],
    });
    expect(withPreview).toMatchObject({ preview: "Sent the numbers", previewRole: "user", previewIsTitle: false, threadId: "a2" });
    const [withoutPreview] = recentConversations({ bots: [bot({ tasks: [{ threadId: "a1", title: "Hiring", updatedAt: 1, lastPreview: "   " }] })], groups: [] });
    expect(withoutPreview).toMatchObject({ preview: "Hiring", previewRole: undefined, previewIsTitle: true });
  });

  it("skips hidden bots, routine runs, and direct messages; folded threads count only when they need the person", () => {
    const [atlas, ...rest] = recentConversations({
      bots: [
        bot({ tasks: [
          { threadId: "a1", title: "Open", updatedAt: 1 },
          { threadId: "run", title: "Routine", updatedAt: 9, routineRunId: "r", unread: true },
          { threadId: "old", title: "Archived", updatedAt: 8, archivedAt: 0 },
          { threadId: "closed", title: "Closed", updatedAt: 7, closedBy: { botId: "x", name: "X", at: 1 } },
        ] }),
        bot({ id: "gone", name: "Gone", threadId: "g1", hidden: true, tasks: [{ threadId: "g1", title: "Hidden", updatedAt: 99 }] }),
      ],
      groups: [room({ id: "dm", dm: true, threadId: "d1" })],
    });
    expect(rest).toEqual([]);
    expect(atlas).toMatchObject({ threadId: "a1", updatedAt: 1, unread: false });
    const [pinged] = recentConversations({
      bots: [bot({ tasks: [
        { threadId: "a1", title: "Open", updatedAt: 1 },
        { threadId: "ping", title: "Archived but unread", updatedAt: 6, archivedAt: 3, unread: true },
      ] })],
      groups: [],
    });
    expect(pinged).toMatchObject({ threadId: "ping", unread: true });
  });

  it("keeps a bot whose threads are all folded away, on its selected thread, at the bottom", () => {
    const rows = recentConversations({
      bots: [
        bot({ tasks: [{ threadId: "a1", title: "Done", updatedAt: 50, archivedAt: 1 }] }),
        bot({ id: "scout", name: "Scout", threadId: "s1", tasks: [{ threadId: "s1", title: "Scan", updatedAt: 2 }] }),
      ],
      groups: [],
    });
    expect(rows.map((row) => row.ownerId)).toEqual(["scout", "atlas"]);
    expect(rows[1]).toMatchObject({ threadId: "a1", active: true, updatedAt: 0 });
  });

  it("aggregates waiting, working, unread, and queued across a bot's threads", () => {
    const rows = recentConversations({
      bots: [
        bot({ unread: true, tasks: [
          { threadId: "a1", title: "Approve", updatedAt: 1, activity: "waiting-on-you" },
          { threadId: "a2", title: "Build", updatedAt: 3, activity: "working", busy: true },
          { threadId: "a3", title: "Quiet", updatedAt: 2, activity: "idle" },
        ] }),
        bot({ id: "builder", name: "Builder", threadId: "b1", tasks: [
          { threadId: "b1", title: "Now", updatedAt: 3 },
          { threadId: "b2", title: "Background", updatedAt: 1, busy: true },
          { threadId: "b3", title: "Next", updatedAt: 2 },
        ] }),
        bot({ id: "quiet", name: "Quiet", threadId: "q1", tasks: [{ threadId: "q1", title: "Idle", updatedAt: 0 }] }),
        bot({ id: "legacy", name: "Legacy", threadId: "l1", activity: "waiting-on-you" }),
      ],
      groups: [],
      queued: { b3: [{}] },
    });
    const byOwner = Object.fromEntries(rows.map((row) => [row.ownerId, row]));
    // waiting outranks working; the bot flag reads for its selected thread
    expect(byOwner.atlas).toMatchObject({ waiting: true, working: false, unread: true, threadId: "a2" });
    expect(byOwner.builder).toMatchObject({ waiting: false, working: true, queued: true, unread: false });
    expect(byOwner.quiet).toMatchObject({ waiting: false, working: false, queued: false, unread: false });
    // a legacy bot without a task list still has its one conversation
    expect(byOwner.legacy).toMatchObject({ ownerName: "Legacy", threadId: "l1", waiting: true, active: true });
  });

  it("reads a room's live state from the room", () => {
    const rows = recentConversations({
      bots: [bot({ id: "scout", name: "Scout", threadId: "s1", activity: "waiting-on-you" })],
      groups: [
        room({ busyBotId: "scout", tasks: [{ threadId: "r1", title: "Kickoff", updatedAt: 4 }, { threadId: "r2", title: "Other", updatedAt: 9 }] }),
        room({ id: "busy", name: "Busy", threadId: "x1", working: true, unread: true }),
      ],
    });
    const byOwner = Object.fromEntries(rows.map((row) => [row.ownerId, row]));
    expect(byOwner.launch).toMatchObject({ waiting: true, working: false, threadId: "r2", active: false, updatedAt: 9 });
    expect(byOwner.busy).toMatchObject({ waiting: false, working: true, unread: true, threadId: "x1", title: "Busy" });
  });

  it("leaves out excluded owners, such as the pinned grid", () => {
    const rows = recentConversations({
      bots: [bot(), bot({ id: "chibi", name: "Chibi", threadId: "c1" })],
      groups: [room()],
      exclude: new Set(["chibi", "launch"]),
    });
    expect(rows.map((row) => row.key)).toEqual(["bot:atlas"]);
  });
});

describe("conversationMatches", () => {
  it("matches owner, latest title, or preview case-insensitively", () => {
    const [row] = recentConversations({ bots: [bot({ tasks: [{ threadId: "a1", title: "Budget", lastPreview: "Numbers are in" }] })], groups: [] });
    expect(conversationMatches(row, "atl")).toBe(true);
    expect(conversationMatches(row, "BUDG")).toBe(true);
    expect(conversationMatches(row, "numbers")).toBe(true);
    expect(conversationMatches(row, "zebra")).toBe(false);
    expect(conversationMatches(row, "  ")).toBe(true);
  });
});
