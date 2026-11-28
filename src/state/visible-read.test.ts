import { describe, expect, it } from "vitest";
import { initialState, reducer, type Bot } from "./store";
import { visibleReadTarget } from "./visible-read";

const bot: Bot = {
  id: "chibi", builtin: "chibi", name: "Chibi", threadId: "open", soul: "", description: "", title: "",
  notifications: true, color: "green", unread: true, messages: [],
  modelSelection: { instanceId: "test", model: "test" },
  tasks: [
    { threadId: "open", title: "Open", createdAt: 1, unread: true, activity: "waiting-on-you" },
    { threadId: "other", title: "Other", createdAt: 2, unread: true },
  ],
};
const hydrate = () => reducer(initialState, { type: "hydrate", bots: [bot], groups: [], computerControl: {} });

describe("visible conversation read acknowledgement", () => {
  it("acknowledges the landing conversation after hydration without a selection event", () => {
    const state = hydrate();
    expect(visibleReadTarget(state)).toEqual({ path: "/api/bots/chibi/read", threadId: "open" });
    expect(state.bots[0].tasks?.[0].activity).toBe("waiting-on-you");
  });
  it("does not clear a different unread conversation or pending approval", () => {
    const state = reducer(hydrate(), { type: "select", id: bot.id });
    expect(state.bots[0].unread).toBe(true);
    expect(visibleReadTarget(state)).toBeNull();
    expect(state.bots[0].tasks?.[0].activity).toBe("waiting-on-you");
    expect(state.bots[0].tasks?.[1].unread).toBe(true);
  });
  it("acknowledges again when a reconnect restores an unread snapshot", () => {
    const read = reducer(hydrate(), { type: "select", id: bot.id });
    const restored = reducer(read, { type: "hydrate", bots: [bot], groups: [], computerControl: {} });
    expect(visibleReadTarget(restored)?.threadId).toBe("open");
  });
  it("does not acknowledge another view or a transcript still loading", () => {
    const state = hydrate();
    expect(visibleReadTarget({ ...state, activeView: "board" })).toBeNull();
    expect(visibleReadTarget({ ...state, bots: [{ ...bot, awaitingThreadSnapshot: true }] })).toBeNull();
  });
});
