/** The one or two plain sentences that tell the owner what a bot can do.
 * Shown on the chat's intro card instead of the persona markdown. */
export const BOT_SUMMARY_MAX = 240;

const HEADING_LINE = /^\s{0,3}#{1,6}(\s|$)/;
const LIST_MARKER = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;

function stripInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+([^`]*)`+/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/(^|\s)#{1,6}\s+/g, "$1")
    .replace(/\s+[—–]\s+|—/g, ", ");
}

/** Markdown lines turned into plain prose lines: headings, rules and code
 * fences are dropped, list and quote markers removed. */
function plainLines(text: string): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || HEADING_LINE.test(raw) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(raw)) continue;
    const line = stripInline(raw.replace(/^\s*>+\s?/, "").replace(LIST_MARKER, "")).trim();
    if (line) lines.push(line);
  }
  return lines;
}

function sentences(text: string): string[] {
  return text.match(/[^.!?]+(?:[.!?]+(?=\s|$)|$)/g)?.map((part) => part.trim()).filter(Boolean) ?? [];
}

function capped(text: string, max = BOT_SUMMARY_MAX): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/, "")}…`;
}

/** Plain text of at most two sentences and BOT_SUMMARY_MAX characters. */
export function sanitizeBotSummary(text: string): string {
  const flat = plainLines(text).join(" ")
    .replace(/^(?:summary|capabilities)\s*:\s*/i, "")
    .replace(/^["'“‘]+|["'”’]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!flat) return "";
  const kept: string[] = [];
  for (const sentence of sentences(flat).slice(0, 2)) {
    const next = [...kept, sentence].join(" ");
    if (kept.length && next.length > BOT_SUMMARY_MAX) break;
    kept.push(sentence);
  }
  return capped(kept.join(" "));
}

/** What the intro card shows while a bot has no summary yet: the first
 * sentence of its description as plain text, else its title. */
export function fallbackBotSummary(bot: { description?: string; title?: string }): string {
  const first = sentences(plainLines(bot.description ?? "").join(" ").replace(/\s+/g, " "))[0];
  if (first) return capped(first);
  return capped(plainLines(bot.title ?? "").join(" "));
}

/** The summary to show for a bot: its own, else the fallback. */
export function botIntroSummary(bot: { summary?: string; description?: string; title?: string }): string {
  return bot.summary?.trim() || fallbackBotSummary(bot);
}
