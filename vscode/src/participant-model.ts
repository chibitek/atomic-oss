// How an @atomic chat request maps onto Atomic: which bot, which thread, and
// the text the bot receives. Pure, so it is testable without VS Code.

import { isDefaultBot } from "./bot-match";
import type { Bot } from "./atomic";

/** Carried on each @atomic reply so the next turn continues the same thread. */
export interface TurnMetadata {
  botId: string;
  botName: string;
  threadId: string;
}

export interface PriorTurn {
  participant: string;
  metadata?: unknown;
}

export type Target =
  | { kind: "bot"; bot: Bot; prompt: string; fresh: boolean }
  | { kind: "unknown-bot"; name: string; names: string[] }
  | { kind: "no-bots" };

export function isTurnMetadata(value: unknown): value is TurnMetadata {
  if (!value || typeof value !== "object") return false;
  const { botId, botName, threadId } = value as Record<string, unknown>;
  return typeof botId === "string" && typeof botName === "string" && typeof threadId === "string";
}

/** The thread the newest @atomic reply in this chat left off on. */
export function lastThread(history: readonly PriorTurn[], participantId: string): TurnMetadata | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const turn = history[index];
    if (turn.participant === participantId && isTurnMetadata(turn.metadata)) return turn.metadata;
  }
  return undefined;
}

/** Longest bot name the prompt starts with, so "Sales Lead fix this" picks
 * "Sales Lead" over "Sales". */
function botNamed(prompt: string, bots: Bot[]): { bot: Bot; rest: string } | undefined {
  const lower = prompt.toLowerCase();
  const matches = bots
    .filter((bot) => {
      const name = bot.name.trim().toLowerCase();
      return name && lower.startsWith(name) && (lower.length === name.length || /[\s,:]/.test(lower[name.length]));
    })
    .sort((a, b) => b.name.length - a.name.length);
  const bot = matches[0];
  if (!bot) return undefined;
  return { bot, rest: prompt.slice(bot.name.trim().length).replace(/^[\s,:]+/, "") };
}

/**
 * `/bot Name message` talks to a named bot in a fresh thread; `/new` starts
 * a fresh thread with the default bot; anything else continues the thread
 * this chat was already in, or starts one with the default bot.
 */
export function resolveTarget(
  command: string | undefined,
  prompt: string,
  bots: Bot[],
  defaultBot: string,
  previous: TurnMetadata | undefined,
): Target {
  if (!bots.length) return { kind: "no-bots" };
  const fallback = bots.find((bot) => isDefaultBot(bot, defaultBot, bots)) ?? bots[0];
  if (command === "bot") {
    const named = botNamed(prompt.trim(), bots);
    if (!named) {
      const name = prompt.trim().split(/\s+/)[0] ?? "";
      return { kind: "unknown-bot", name, names: bots.map((bot) => bot.name) };
    }
    return { kind: "bot", bot: named.bot, prompt: named.rest, fresh: true };
  }
  if (command === "new") return { kind: "bot", bot: fallback, prompt: prompt.trim(), fresh: true };
  const continued = previous && bots.find((bot) => bot.id === previous.botId);
  if (continued) return { kind: "bot", bot: continued, prompt: prompt.trim(), fresh: false };
  return { kind: "bot", bot: fallback, prompt: prompt.trim(), fresh: true };
}
