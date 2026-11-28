import { describe, expect, it } from "vitest";

import type { Bot, Message } from "@/state/store";
import { messageVersions } from "./message-versions";

const message = (id: string, at: number, parentId: string | null = null, role: Message["role"] = "user") =>
  ({ id, at, parentId, role, kind: "text", text: id }) as Message;

describe("messageVersions", () => {
  it("returns each edit group oldest first without reordering the transcript", () => {
    const second = message("second", 3, "root");
    const reply = message("reply", 4, "root", "bot");
    const otherRoot = message("other-root", 5);
    const root = message("root", 1);
    const first = message("first", 2, "root");
    const bot = { messages: [second, reply, otherRoot, root, first] } as Bot;

    expect(messageVersions(bot, second).map((entry) => entry.id)).toEqual(["first", "second"]);
    expect(messageVersions(bot, root).map((entry) => entry.id)).toEqual(["root", "other-root"]);
    expect(messageVersions(bot, reply)).toEqual([reply]);
    expect(bot.messages.map((entry) => entry.id)).toEqual(["second", "reply", "other-root", "root", "first"]);
  });

  it("shares groups across bubbles and refreshes them for a new transcript", () => {
    const first = message("first", 2, "root");
    const second = message("second", 3, "root");
    const bot = { messages: [second, first] } as Bot;

    const versions = messageVersions(bot, first);
    expect(messageVersions(bot, second)).toBe(versions);

    bot.messages = [...bot.messages];
    expect(messageVersions(bot, second)).not.toBe(versions);
    expect(messageVersions(bot, second).map((entry) => entry.id)).toEqual(["first", "second"]);
  });
});
