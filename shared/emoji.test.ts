import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { emojiCatalog, emojiSkinTones, findEmoji, isReactionEmoji } from "./emoji";

describe("native emoji reactions", () => {
  it("shares the exact catalog with iOS", () => {
    expect(JSON.parse(readFileSync("ios/Sources/CompanionCore/Resources/emoji-catalog.json", "utf8"))).toEqual(emojiCatalog);
  });
  it("preserves joined families, skin tones, flags and presentation selectors", () => {
    for (const emoji of ["👨‍👩‍👧‍👦", "🧑🏽‍🚀", "🇺🇸", "❤️", "❤", "1️⃣"]) expect(isReactionEmoji(emoji)).toBe(true);
    expect(isReactionEmoji("🧑🏽‍🚀".slice(0, 6))).toBe(false);
    for (const input of [null, 42, {}, "", "hello", "👍👎", "👍\uFE0F\uFE0F", "<script>", "x".repeat(1000)]) expect(isReactionEmoji(input)).toBe(false);
  });
  it("searches the complete catalog with categories and skin tone names", () => {
    expect(emojiSkinTones("👍")).toHaveLength(6);
    expect(emojiSkinTones("👍🏽")).toHaveLength(6);
    expect(emojiSkinTones("😂")).toHaveLength(1);
    expect(emojiCatalog).toHaveLength(3963);
    expect(new Set(emojiCatalog.map(item => item[0])).size).toBe(emojiCatalog.length);
    expect(findEmoji("astronaut medium skin tone").some(([emoji]) => emoji === "🧑🏽‍🚀")).toBe(true);
    expect(findEmoji("United States", "Flags").map(item => item[0])).toContain("🇺🇸");
    expect(findEmoji("United States", "Food & Drink")).toEqual([]);
  });
});
