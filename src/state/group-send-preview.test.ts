import { describe, expect, it } from "vitest";

import { initialState, reducer, type Group } from "./store";

describe("sendGroup", () => {
  it("shows the sent text as the room's chat-list preview at once", () => {
    const group: Group = {
      id: "room",
      threadId: "room-thread",
      name: "Room",
      memberIds: ["bot"],
      defaultResponder: { kind: "member", botId: "bot" },
      bulletin: "",
      unread: false,
      createdAt: 1,
      messages: [],
      tasks: [{ threadId: "room-thread", title: "Room", createdAt: 1, updatedAt: 1, lastPreview: "old", lastRole: "bot" }],
    };

    const sent = reducer(
      { ...initialState, groups: [group] },
      { type: "sendGroup", groupId: group.id, threadId: group.threadId, sendId: "s1", text: "hello", mode: "chat" },
    );

    expect(sent.groups[0]?.tasks?.[0]).toMatchObject({ lastPreview: "hello", lastRole: "user" });
  });
});
