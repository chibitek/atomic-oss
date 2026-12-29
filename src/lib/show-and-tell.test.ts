import { describe, expect, it } from "vitest";
import { describeCapture } from "../../electron/point-protocol.mjs";
import { composeMessage, pointedAttachment, splitTranscriptAttachments } from "./composer-attachments";
import { promptText } from "../../server/nexus-memory/outcome";
import { askBarBot, popupBot } from "./show-and-tell";

const block = describeCapture({ what: "spot", point: { x: 1, y: 2 }, display: { x: 0, y: 0, width: 10, height: 10 }, app: "Safari" });

describe("a capture in a message", () => {
  const text = composeMessage("What is this?", [pointedAttachment("a spot in Safari", block)]);

  it("shows as a chip, never as its block", () => {
    expect(splitTranscriptAttachments(text)).toEqual({ display: "What is this?", images: [], files: [], pointed: ["a spot in Safari"] });
  });

  it("is not remembered as the person's words", () => {
    expect(promptText(text)).toBe("What is this?");
  });

  it("stays as typed when the block has no end", () => {
    const open = '<pointed-screen label="x">\nhello';
    expect(splitTranscriptAttachments(open)).toEqual({ display: open, images: [], files: [] });
  });
});

describe("the popup's bot", () => {
  const bots = [{ id: "chibi", name: "Chibi", builtin: "chibi", chiefOfStaff: true }, { id: "me", name: "Private", personal: true as const }, { id: "ann", name: "Ann" }, { id: "phi", name: "Phi", hipaa: true }];
  it("is the one on screen, else the Chief of Staff", () => {
    expect(popupBot(bots, "ann")?.id).toBe("ann");
    for (const kept of ["me", "phi", ""]) expect(popupBot(bots, kept)?.id).toBe("chibi");
  });

  it("is always the Chief of Staff for the Ask bar, and nobody when that one keeps the screen out", () => {
    expect(askBarBot(bots)?.id).toBe("chibi");
    expect(askBarBot(bots.map((bot) => ({ ...bot, hipaa: true })))).toBeUndefined();
  });
});
