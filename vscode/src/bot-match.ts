import type { Bot } from "./atomic";

/** Whether a bot is the one the atomic.defaultBot setting names ("Chibi" also means the Chief of Staff). */
export function isDefaultBot(bot: Bot, wanted: string, bots: Bot[]): boolean {
  const name = wanted.trim().toLowerCase();
  if (bot.id === wanted.trim() || bot.name.trim().toLowerCase() === name) return true;
  if (["chibi", "chief", "chief of staff"].includes(name) && !bots.some((other) => other.name.trim().toLowerCase() === name)) {
    return bot.chiefOfStaff && !bot.section;
  }
  return false;
}
