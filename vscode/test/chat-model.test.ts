import { describe, expect, it } from "vitest";

import { botStatus, orderBots, type Bot } from "../src/atomic";
import { latestRequestTime, statusFromWait, toViewMessages, withPending, type ViewMessage } from "../src/chat-model";

const bot = (patch: Partial<Bot>): Bot => ({ id: patch.name ?? "x", name: "x", chiefOfStaff: false, busy: false, tasks: [], ...patch });

describe("team", () => {
  it("puts Chibi first, then team chiefs, then bots by name", () => {
    const ordered = orderBots([bot({ name: "Zed" }), bot({ name: "Lead", chiefOfStaff: true, section: "Sales" }), bot({ name: "Ada" }), bot({ name: "Chibi", chiefOfStaff: true })]);
    expect(ordered.map((entry) => entry.name)).toEqual(["Chibi", "Lead", "Ada", "Zed"]);
  });

  it("reads status from activity", () => {
    expect(botStatus({ busy: true, activity: "waiting-on-you" })).toBe("waiting");
    expect(botStatus({ busy: true, activity: "working" })).toBe("working");
    expect(botStatus({ busy: false, activity: "idle" })).toBe("idle");
  });
});

describe("chat messages", () => {
  it("keeps text, summarizes tools and flags what waits on the person", () => {
    const view = toViewMessages([
      { id: "1", role: "user", kind: "text", text: "hi", from: { name: "VS Code" } },
      { id: "2", role: "bot", kind: "tool", tool: { name: "bash", ok: true } },
      { id: "3", role: "bot", kind: "card", card: { title: "Run rm?", answered: false } },
      { id: "4", role: "bot", kind: "card", card: { title: "Old", answered: true } },
      { id: "5", role: "bot", kind: "text", text: "<img src=x onerror=alert(1)>" },
      { id: "6", role: "bot", kind: "text", text: "  " },
    ], "Chibi");
    expect(view).toEqual([
      { id: "1", role: "you", author: "VS Code", text: "hi", markdown: true },
      { id: "2", role: "steps", author: "Chibi", text: "", markdown: false, steps: [{ name: "bash", ok: true }] },
      { id: "3", role: "event", author: "Chibi", text: "Waiting for your answer in Atomic: Run rm?", markdown: false },
      { id: "5", role: "bot", author: "Chibi", text: "<img src=x onerror=alert(1)>", markdown: true },
    ]);
  });
});

describe("tool steps", () => {
  it("collapses consecutive tool calls into one line between messages", () => {
    const view = toViewMessages([
      { id: "1", role: "user", text: "go" },
      { id: "2", role: "bot", kind: "tool", tool: { name: "read_file", ok: true } },
      { id: "3", role: "bot", kind: "tool", tool: { name: "bash", spoken: "Ran tests", ok: false } },
      { id: "4", role: "bot", kind: "text", text: "Done" },
      { id: "5", role: "bot", kind: "tool", tool: {} },
    ], "Chibi");
    expect(view.map((message) => [message.id, message.role, message.steps])).toEqual([
      ["1", "you", undefined],
      ["2", "steps", [{ name: "read_file", ok: true }, { name: "Ran tests", ok: false }]],
      ["4", "bot", undefined],
      ["5", "steps", [{ name: "a tool", ok: true }]],
    ]);
  });
});

describe("turn timing and stops", () => {
  it("times each steps line from its request to the turn's last message", () => {
    const view = toViewMessages([
      { id: "u1", role: "user", text: "go", at: 1_000 },
      { id: "t1", role: "bot", kind: "tool", tool: { name: "read" }, at: 2_000 },
      { id: "t2", role: "bot", kind: "tool", tool: { name: "bash" }, at: 5_000 },
      { id: "r1", role: "bot", kind: "text", text: "Done", at: 35_000 },
      { id: "u2", role: "user", text: "again", at: 90_000 },
      { id: "t3", role: "bot", kind: "tool", tool: { name: "grep" }, at: 91_000 },
    ], "Chibi");
    expect(view.filter((message) => message.role === "steps").map((message) => [message.id, message.durationMs])).toEqual([["t1", 34_000], ["t3", 1_000]]);
  });

  it("marks a stopped request as Interrupted where its turn ends", () => {
    const view = toViewMessages([
      { id: "u1", role: "user", text: "long job", requestCancelled: true },
      { id: "t1", role: "bot", kind: "tool", tool: { name: "bash" } },
      { id: "u2", role: "user", text: "shorter" },
      { id: "r2", role: "bot", kind: "text", text: "ok" },
      { id: "u3", role: "user", text: "stop this too", requestCancelled: true },
    ], "Chibi");
    expect(view.map((message) => [message.id, message.role])).toEqual([
      ["u1", "you"], ["t1", "steps"], ["u1:interrupted", "interrupted"],
      ["u2", "you"], ["r2", "bot"],
      ["u3", "you"], ["u3:interrupted", "interrupted"],
    ]);
  });

  it("starts the working timer at the latest request and settles an interrupted wait", () => {
    expect(latestRequestTime([{ id: "a", role: "user", at: 5 }, { id: "b", role: "bot", at: 9 }, { id: "c", role: "user", at: "1970-01-01T00:00:01.000Z" }])).toBe(1_000);
    expect(latestRequestTime([{ id: "b", role: "bot", at: 9 }])).toBeUndefined();
    expect(statusFromWait("interrupted")).toBe("idle");
  });
});

describe("optimistic send", () => {
  const you = (id: string, pending = false): ViewMessage => ({ id, role: "you", author: "You", text: "hi", markdown: true, ...(pending ? { pending } : {}) });
  const pending = { message: you("pending-1", true), userCountBefore: 1 };

  it("keeps the sent message on screen until Atomic has stored it", () => {
    expect(withPending([you("a")], pending)).toEqual({ messages: [you("a"), you("pending-1", true)], pending });
  });

  it("drops it once the read includes the stored copy", () => {
    expect(withPending([you("a"), you("b")], pending)).toEqual({ messages: [you("a"), you("b")], pending: undefined });
  });
});
