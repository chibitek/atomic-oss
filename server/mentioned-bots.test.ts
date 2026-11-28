import { describe, expect, it } from "vitest";

import { mentionedBots } from "./store.ts";

describe("mentionedBots with text that changes length when lowercased", () => {
  const peers = [
    { id: "1", name: "New Bot" },
    { id: "3", name: "Milind" },
  ];

  it("finds a tag that follows a letter whose lowercase form is longer", () => {
    // "İ".toLowerCase() is two UTF-16 units, so indices into the lowered text
    // run ahead of the original from there on.
    expect(mentionedBots("İş raporu @Milind please", peers).map((b) => b.id)).toEqual(["3"]);
  });

  it("still refuses an @ inside a word after such a letter", () => {
    expect(mentionedBots("İİ mail@Milind", peers)).toEqual([]);
  });
});
