import data from "./emoji-catalog.json" with { type: "json" };

// Unicode Emoji 18.0, fully-qualified sequences. Native fonts supply the artwork.
// Source: https://unicode.org/Public/18.0.0/emoji/emoji-test.txt
// License: emoji-LICENSE.txt. Keep sequences intact, including ZWJ and modifiers.
export const emojiCatalog = data as [emoji: string, name: string, category: string][];
export const quickEmoji = ["👍", "👎", "❤️", "😂", "🎉"];
const known = new Set(emojiCatalog.flatMap(([emoji]) => [emoji, emoji.replaceAll("\uFE0F", "")]));
export function isReactionEmoji(value: unknown): value is string {
  return typeof value === "string" && value.length <= 64 && known.has(value);
}
export function findEmoji(query: string, category = "") {
  const words = query.toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  return emojiCatalog.filter(([emoji, name, group]) => (!category || category === group) &&
    words.every(word => emoji.includes(word) || name.toLocaleLowerCase().includes(word)));
}
export const nativeEmojiFont = '"Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", emoji, sans-serif';

const withoutTone = (emoji: string) => emoji.replace(/[\u{1F3FB}-\u{1F3FF}]/gu, "");
const tones = new Map<string, typeof emojiCatalog>();
for (const entry of emojiCatalog) {
  const base = withoutTone(entry[0]);
  const family = tones.get(base) ?? [];
  family.push(entry); tones.set(base, family);
}
export function emojiSkinTones(emoji: string) {
  return tones.get(withoutTone(emoji)) ?? [];
}
