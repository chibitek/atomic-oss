import { describe, expect, it } from "vitest";

import type { Bot } from "../src/atomic";
import { historyEntries, isEditorSender, relativeTime, rememberChat, type EditorChatRecord } from "../src/history";

const bot = (patch: Partial<Bot>): Bot => ({ id: "b", name: "Bot", chiefOfStaff: false, busy: false, tasks: [], ...patch });

const team: Bot[] = [
  bot({
    id: "chibi",
    name: "Chibi",
    tasks: [
      { taskId: "t1", title: "Fix login", createdAt: "2026-09-20T10:00:00Z", activity: "idle" },
      { taskId: "t2", title: "Ship docs", createdAt: "2026-09-22T10:00:00Z", busy: true, activity: "working" },
      { taskId: "t-app", title: "Main chat", createdAt: "2026-09-25T10:00:00Z" },
    ],
  }),
  bot({ id: "sam", name: "Sam", tasks: [{ taskId: "t3", title: "", createdAt: Date.parse("2026-09-21T10:00:00Z"), activity: "waiting-on-you" }] }),
];

const records: EditorChatRecord[] = [
  { botId: "chibi", threadId: "t1", folder: "/repo/a", createdAt: 1 },
  { botId: "chibi", threadId: "t2", folder: "/repo/b", createdAt: 2 },
  { botId: "sam", threadId: "t3", folder: "/repo/a", title: "Review auth", createdAt: 3 },
  { botId: "chibi", threadId: "deleted", folder: "/repo/a", createdAt: 4 },
  { botId: "gone-bot", threadId: "t9", folder: "/repo/a", createdAt: 5 },
];

describe("editor chat history", () => {
  it("lists this workspace's editor threads newest first, never the bot's other threads", () => {
    const entries = historyEntries(records, team, { scope: "workspace", folder: "/repo/a" });
    expect(entries.map((entry) => [entry.threadId, entry.title, entry.botName, entry.status])).toEqual([
      ["t3", "Review auth", "Sam", "waiting"],
      ["t1", "Fix login", "Chibi", "idle"],
    ]);
  });

  it("lists every workspace for View all, hiding threads Atomic no longer has", () => {
    const entries = historyEntries(records, team, { scope: "all" });
    expect(entries.map((entry) => entry.threadId)).toEqual(["t2", "t3", "t1"]);
    expect(entries[0]).toMatchObject({ status: "working", folder: "/repo/b", createdAt: Date.parse("2026-09-22T10:00:00Z") });
  });

  it("treats an empty window as its own workspace", () => {
    expect(historyEntries([{ botId: "chibi", threadId: "t1", createdAt: 1 }], team, { scope: "workspace" })).toHaveLength(1);
    expect(historyEntries([{ botId: "chibi", threadId: "t1", createdAt: 1 }], team, { scope: "workspace", folder: "/repo/a" })).toHaveLength(0);
  });

  it("remembers each thread once, newest first, keeping where it started", () => {
    let list = rememberChat([], { botId: "chibi", threadId: "t1", folder: "/a", createdAt: 1 });
    list = rememberChat(list, { botId: "chibi", threadId: "t2", folder: "/a", createdAt: 2 });
    list = rememberChat(list, { botId: "chibi", threadId: "t1", folder: "/b", title: "Renamed", createdAt: 3 });
    expect(list).toEqual([
      { botId: "chibi", threadId: "t1", folder: "/a", title: "Renamed", createdAt: 1 },
      { botId: "chibi", threadId: "t2", folder: "/a", createdAt: 2 },
    ]);
    expect(rememberChat(list, { botId: "x", threadId: "t3", createdAt: 4 }, 2).map((entry) => entry.threadId)).toEqual(["t3", "t1"]);
  });

  it("recognises messages sent by connected editors", () => {
    expect(isEditorSender({ sender: { name: "VS Code", id: "assistant:1" } })).toBe(true);
    expect(isEditorSender({ from: { name: "cursor" } })).toBe(true);
    expect(isEditorSender({ from: { name: "Erick" } })).toBe(false);
    expect(isEditorSender({})).toBe(false);
  });

  it("formats ages compactly", () => {
    const now = Date.parse("2026-09-29T12:00:00Z");
    expect(relativeTime(now - 10_000, now)).toBe("now");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5m");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3h");
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe("2d");
    expect(relativeTime(Date.parse("2026-09-03T12:00:00Z"), now)).toBe("Sep 3");
    expect(relativeTime(Date.parse("2025-09-03T12:00:00Z"), now)).toBe("Sep 3, 2025");
    expect(relativeTime(0, now)).toBe("");
  });
});
