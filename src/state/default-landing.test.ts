// First open, a new window and a removed selection land on the Chief of
// Staff (src/lib/default-bot.ts); a choice the person made stays.
import { describe, expect, it } from "vitest";

import { initialState, reducer, type AppState, type Bot, type Group } from "./store";

const bot = (id: string, name: string, extra: Partial<Bot> = {}): Bot => ({
  id, threadId: `${id}-thread`, name, title: "", description: "", notifications: true, color: "green",
  unread: false, busy: false, activity: "idle", modelSelection: { instanceId: "default", model: "default-model" },
  approvalMode: "ask", alwaysAllow: [], messages: [], ...extra,
});

const claude = bot("claude-personal", "Claude (Personal)");
const qwen = bot("qwen", "Qwen");
const morpheus = bot("morpheus", "Morpheus", { personal: true, pinned: true });
const chibi = bot("chibi", "Chibi", { builtin: "chibi", chiefOfStaff: true, pinned: true });
const roster = [claude, qwen, morpheus, chibi];

const hydrate = (state: AppState, bots: Bot[], groups: Group[] = []) =>
  reducer(state, { type: "hydrate", bots, groups, computerControl: {} });

describe("default landing bot", () => {
  it("first run picks the Primary Bot, not the first bot in the roster", () => {
    expect(hydrate(initialState, roster).selectedId).toBe("chibi");
  });

  it("first run picks a Chief of Staff by name when there is no primary flag", () => {
    const cos = bot("cos", "Chief of Staff");
    expect(hydrate(initialState, [claude, qwen, cos]).selectedId).toBe("cos");
  });

  it("falls back to the old first bot when no Chief of Staff is present", () => {
    expect(hydrate(initialState, [claude, qwen, morpheus]).selectedId).toBe("claude-personal");
  });

  it("keeps the person's explicit choice across a re-hydrate", () => {
    const chosen = reducer(hydrate(initialState, roster), { type: "select", id: "qwen" });
    expect(chosen.selectedId).toBe("qwen");
    expect(hydrate(chosen, roster).selectedId).toBe("qwen");
  });

  it("a new window, which starts with no selection, lands on the primary", () => {
    hydrate(reducer(hydrate(initialState, roster), { type: "select", id: "qwen" }), roster);
    const freshWindow = hydrate({ ...initialState }, roster);
    expect(freshWindow.selectedId).toBe("chibi");
  });

  it("lands on the Chief of Staff when the open room or bot goes away", () => {
    const group: Group = { id: "room", name: "Room", threadId: "room-thread", memberIds: [], createdAt: 1,
      defaultResponder: { kind: "everyone" }, bulletin: "", unread: false, messages: [] };
    const inRoom = reducer(hydrate(initialState, roster, [group]), { type: "select", id: "room" });
    expect(reducer(inRoom, { type: "groupDeleted", groupId: "room" }).selectedId).toBe("chibi");
    const onQwen = reducer(hydrate(initialState, roster), { type: "select", id: "qwen" });
    expect(reducer(onQwen, { type: "deleteBot", botId: "qwen" }).selectedId).toBe("chibi");
  });
});
