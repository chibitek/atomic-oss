// Brain dump to tasks (idea from a Claude Duet walkthrough, see
// /Users/erick/workspace/briefs/ for the source notes). One pasted message
// splits into separate task lines, each scored against the team roster's own
// keywords so it can be routed to the bot that already owns that ground.
// Pure and dependency free, same shape as team-rooms.ts, so it can run
// server-side or in a room/edge function without change.
//
// This does NOT dispatch anything. It returns a routing proposal; the
// caller still needs a human "yes" per task (coordinate_bots or
// start_thread), same as every other Atomic action that touches a bot.

export interface DumpBotTarget {
  id: string;
  name: string;
  /** Lowercase keywords pulled from the bot's own description/persona. */
  keywords: string[];
}

/** Words too common in bot descriptions to say anything about routing. */
const STOPWORDS = new Set("about after also assistant before bots chibitek every from general have helps into just like more only other over same than that their them then they this what when where which with work works your".split(" "));

/** A bot's keywords, read at call time from what the roster already says
 * about it (name, title, description, summary): no stored keyword list to
 * drift. Lowercase words of four letters or more, minus STOPWORDS. */
export function botKeywords(bot: { name: string; title?: string; description?: string; summary?: string }): string[] {
  const text = [bot.name, bot.title, bot.description, bot.summary].filter(Boolean).join(" ").toLocaleLowerCase();
  return [...new Set(text.match(/[\p{L}\p{N}]{4,}/gu) ?? [])].filter((word) => !STOPWORDS.has(word));
}

export interface DumpTask {
  text: string;
  botId: string | null;
  botName: string | null;
  /** Keyword hits that produced the match; empty when unrouted. */
  score: number;
}

const BULLET_PREFIX = /^[\s]*(?:[-*•]|\d+[.)])\s+/;

/** One pasted dump into separate task lines. Newline-delimited (bullets,
 * numbered lists, plain lines) is the common case. A single long line with
 * no breaks falls back to sentence splitting so one brain dump sentence
 * doesn't become one giant unrouted task. */
export function splitDumpIntoLines(dump: string): string[] {
  const byLine = dump
    .split(/\r?\n+/)
    .map((line) => line.replace(BULLET_PREFIX, "").trim())
    .filter(Boolean);
  if (byLine.length > 1) return byLine;
  const only = byLine[0] ?? dump.trim();
  if (!only) return [];
  if (only.length < 200) return [only];
  return only
    .split(/(?<=[.!?])\s+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The bot whose keywords best match this task text, by substring hit
 * count. Null botId means no bot's keywords matched at all: route to
 * Erick, don't guess. */
function routeTask(text: string, bots: DumpBotTarget[]): { botId: string | null; botName: string | null; score: number } {
  const lower = text.toLocaleLowerCase();
  let best: DumpBotTarget | null = null;
  let bestScore = 0;
  for (const bot of bots) {
    const score = bot.keywords.reduce((n, kw) => n + (kw && lower.includes(kw.toLocaleLowerCase()) ? 1 : 0), 0);
    if (score > bestScore) {
      best = bot;
      bestScore = score;
    }
  }
  return { botId: best?.id ?? null, botName: best?.name ?? null, score: bestScore };
}

/** Split a brain dump into tasks and propose a bot for each. Caller
 * presents each as a yes/no action; nothing here starts a thread. */
export function brainDumpToTasks(dump: string, bots: DumpBotTarget[]): DumpTask[] {
  return splitDumpIntoLines(dump).map((text) => ({ text, ...routeTask(text, bots) }));
}
