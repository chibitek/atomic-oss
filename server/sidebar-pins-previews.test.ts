// The Chats sidebar reads two server-derived facts: when a bot or room was
// pinned (pinnedAt orders the pinned grid) and what each thread last said
// (lastPreview, so a list of threads never has to load their transcripts).
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store, toWireTask, type BotRecord, type GroupRecord } from "./store.ts";
import { THREAD_PREVIEW_MAX_CHARS, clipThreadPreview, latestThreadPreview, threadPreviewOf } from "../shared/thread-preview.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "default" });
const savedBots = (): BotRecord[] => JSON.parse(readFileSync(join(DATA_DIR, "bots.json"), "utf8"));
const savedGroups = (): GroupRecord[] => JSON.parse(readFileSync(join(DATA_DIR, "groups.json"), "utf8"));

describe("thread preview text", () => {
  it("previews only what a person or bot said, flattened and clipped", () => {
    expect(threadPreviewOf({ role: "bot", kind: "text", text: "  Line one\n\nline   two " })).toEqual({ lastPreview: "Line one line two", lastRole: "bot" });
    expect(threadPreviewOf({ role: "bot", kind: "activity", text: "Bash" })).toBeNull();
    expect(threadPreviewOf({ role: "user", kind: "text", text: "   " })).toBeNull();
    const long = clipThreadPreview("word ".repeat(100));
    expect([...long]).toHaveLength(THREAD_PREVIEW_MAX_CHARS);
    expect(long.endsWith("…")).toBe(true);
    expect(latestThreadPreview([
      { role: "user", kind: "text", text: "first", at: 1 },
      { role: "bot", kind: "options", text: "card", at: 3 },
      { role: "bot", kind: "text", text: "reply", at: 2 },
    ])).toEqual({ lastPreview: "reply", lastRole: "bot" });
  });
});

describe("sidebar pins and previews in the store", () => {
  it("persists exact result review without clearing a new response", () => {
    rmSync(DATA_DIR, { recursive: true, force: true });
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    store.patchTask(bot.id, bot.threadId, { readyResult: { id: "response-1", at: 10 }, reviewedResultId: "response-1" });
    const restored = new Store(selection);
    expect(restored.taskByThread(bot.id, bot.threadId)?.reviewedResultId).toBe("response-1");
    restored.patchTask(bot.id, bot.threadId, { readyResult: { id: "response-2", at: 20 } });
    expect(restored.taskByThread(bot.id, bot.threadId)).toMatchObject({ readyResult: { id: "response-2" }, reviewedResultId: "response-1" });
  });

  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("stamps a bot's pin time on pin, keeps it on a repeat pin, and clears it on unpin", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    vi.spyOn(Date, "now").mockReturnValue(1_000);
    store.patchBot(bot.id, { pinned: true });
    expect(store.bot(bot.id)).toMatchObject({ pinned: true, pinnedAt: 1_000 });
    vi.spyOn(Date, "now").mockReturnValue(2_000);
    store.patchBot(bot.id, { pinned: true });
    expect(store.bot(bot.id)?.pinnedAt).toBe(1_000);
    store.patchBot(bot.id, { pinned: false });
    expect(store.bot(bot.id)?.pinnedAt).toBeUndefined();
    expect(savedBots().find((entry) => entry.id === bot.id)).not.toHaveProperty("pinnedAt");
    vi.restoreAllMocks();
  });

  it("pins a room with only true stored, and unpins it without leaving a stamp", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const room = store.createGroup("Launch", [bot.id]);
    vi.spyOn(Date, "now").mockReturnValue(5_000);
    store.patchGroup(room.id, { pinned: true });
    vi.restoreAllMocks();
    expect(savedGroups().find((entry) => entry.id === room.id)).toMatchObject({ pinned: true, pinnedAt: 5_000 });
    store.patchGroup(room.id, { pinned: false });
    const saved = savedGroups().find((entry) => entry.id === room.id)!;
    expect("pinned" in saved).toBe(false);
    expect("pinnedAt" in saved).toBe(false);
  });

  it("keeps each thread's last text as its preview, for bot and room threads alike", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const other = store.createTask(bot.id, "Other", false)!;
    store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Can you draft the plan?" });
    store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "Here is the draft." });
    store.appendMessage(bot.threadId, { role: "bot", kind: "activity", tool: { name: "Write" } });
    expect(toWireTask(store.taskByThread(bot.id, bot.threadId)!)).toMatchObject({ lastPreview: "Here is the draft.", lastRole: "bot" });
    expect(store.taskByThread(bot.id, other.threadId)?.lastPreview).toBeUndefined();

    const room = store.createGroup("Launch", [bot.id]);
    store.appendMessage(room.threadId, { role: "user", kind: "text", text: "Ship it" });
    expect(store.groupTaskByThread(room.id, room.threadId)).toMatchObject({ lastPreview: "Ship it", lastRole: "user" });
  });

  it("follows a streamed reply that is still the newest message", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const reply = store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "Work" });
    store.patchMessage(bot.threadId, reply.id, { text: "Working on the budget now" });
    expect(store.taskByThread(bot.id, bot.threadId)?.lastPreview).toBe("Working on the budget now");
  });

  it("rebuilds previews from stored messages after a restart", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    store.appendMessage(bot.threadId, { role: "bot", kind: "text", text: "Saved only in the transcript" });
    // Message writes never rewrite bots.json; the preview lives in memory.
    expect(savedBots().find((entry) => entry.id === bot.id)!.tasks![0]).not.toHaveProperty("lastPreview");
    const restarted = new Store(selection);
    expect(restarted.taskByThread(bot.id, bot.threadId)).toMatchObject({ lastPreview: "Saved only in the transcript", lastRole: "bot" });
  });
});
