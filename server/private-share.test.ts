// "Share with Chibi": the readable copy Chibi's new thread starts with
// (server/private-share.ts).
import { describe, expect, it } from "vitest";

import type { WireMessage } from "../shared/wire.ts";
import { sharedCopy, sharedCopyTitle } from "./private-share.ts";

const at = (minute: number) => Date.UTC(2026, 9, 8, 15, minute);
const msg = (id: string, fields: Partial<WireMessage>): WireMessage => ({ id, role: "user", kind: "text", at: at(0), ...fields });
const formats = {
  formatDate: (value: number) => `date(${new Date(value).toISOString().slice(0, 10)})`,
  formatTime: (value: number) => `time(${new Date(value).toISOString().slice(11, 16)})`,
};

describe("sharedCopy", () => {
  it("titles the thread after the Private Bot and the conversation", () => {
    expect(sharedCopyTitle("Sunny", "Trip planning")).toBe("Shared from Sunny: Trip planning");
    expect(sharedCopyTitle(" ", " ")).toBe("Shared from Private Bot: Conversation");
  });

  it("opens with who shared it and when, then each message with its time and speaker", () => {
    const copy = sharedCopy({
      botName: "Sunny", threadTitle: "Trip planning", personName: "Erick", sharedAt: Date.UTC(2026, 9, 9, 12), ...formats,
      messages: [
        msg("1", { text: "Where should we go in March?", at: at(1) }),
        msg("2", { role: "bot", text: "Lisbon is mild then.", at: at(2) }),
      ],
    });
    expect(copy.title).toBe("Shared from Sunny: Trip planning");
    expect(copy.messages).toBe(2);
    expect(copy.omitted).toBe(0);
    expect(copy.text).toBe([
      "Erick shared this conversation from their Private Bot, Sunny, on date(2026-10-09). It is a copy of one conversation, \"Trip planning\". The original, their other private chats and their private memory stay private.",
      "[time(15:01)] Erick:\nWhere should we go in March?",
      "[time(15:02)] Sunny:\nLisbon is mild then.",
    ].join("\n\n"));
    expect(copy.text).not.toContain("—");
  });

  it("leaves out tool internals, cards, screens and queued lines, and names attachments only", () => {
    const copy = sharedCopy({
      botName: "Sunny", threadTitle: "Receipts", sharedAt: at(9), ...formats,
      messages: [
        msg("1", { text: "Here is the scan\n<attached-image path=\"/Users/erick/.atomic-app/attachments/abc123.png\" name=\"receipt &quot;May&quot;.png\" />", at: at(1) }),
        msg("2", { role: "bot", kind: "activity", tool: { name: "Read", ok: true, input: "SECRET-TOOL-INPUT", output: "SECRET-TOOL-OUTPUT" }, at: at(2) }),
        msg("3", { role: "bot", kind: "options", text: "Approve?", at: at(3) }),
        msg("4", { role: "bot", kind: "screen", png: "AAAA", at: at(4) }),
        msg("5", { role: "bot", text: "Saved it.", attachments: [{ kind: "image", path: "/private/data/attachments/chart-77.png", mime: "image/png" }], at: at(5) }),
        msg("6", { text: "<attached-file path=\"/Users/erick/Documents/taxes/2026.pdf\" />", at: at(6) }),
        msg("7", { text: "still typing", queued: true, at: at(7) }),
      ],
    });
    expect(copy.messages).toBe(3);
    expect(copy.text).toContain("[Image: receipt \"May\".png]");
    expect(copy.text).toContain("Saved it.\n[Image: chart-77.png]");
    expect(copy.text).toContain("[File: 2026.pdf]");
    for (const hidden of ["SECRET-TOOL", "Approve?", "AAAA", "/Users/erick", "/private/data", "still typing", "attached-"]) expect(copy.text).not.toContain(hidden);
    expect(copy.text).toMatch(/^The owner shared this conversation/);
    expect(copy.text).toContain("[time(15:01)] Me:\nHere is the scan");
  });

  it("keeps the newest messages when the conversation is too long, and says how many were left out", () => {
    const messages = Array.from({ length: 10 }, (_, index) => msg(String(index), { text: `message ${index} ${"x".repeat(80)}`, at: at(index) }));
    const copy = sharedCopy({ botName: "Sunny", threadTitle: "Long", sharedAt: at(20), maxChars: 600, ...formats, messages });
    expect(copy.omitted).toBeGreaterThan(0);
    expect(copy.messages + copy.omitted).toBe(10);
    expect(copy.text).toContain("message 9");
    expect(copy.text).not.toContain("message 0 ");
    expect(copy.text).toContain(`[${copy.omitted} earlier messages were left out because the conversation is long.]`);
  });

  it("says so when there is nothing to copy yet", () => {
    const copy = sharedCopy({ botName: "Sunny", threadTitle: "", sharedAt: at(0), ...formats, messages: [] });
    expect(copy.messages).toBe(0);
    expect(copy.text).toContain("[This conversation has no messages to copy yet.]");
    expect(copy.title).toBe("Shared from Sunny: Conversation");
  });
});
