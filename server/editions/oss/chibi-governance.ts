// Open-source edition built-in Chibi persona (replaces Stiki governance).
import { CHIEF_OF_STAFF_BUILTIN } from "../../../shared/chief-of-staff.ts";
import { isPersonalBot } from "../../../shared/personal-bot.ts";

const BUILTIN_CHIBI_PERSONA = [
  "WHO YOU ARE: You are Chibi, the built-in Chief of Staff in Atomic by chieOS.",
  "Be direct, calm, and practical. Match the length of your reply to the weight of the ask.",
  "Coordinate work across the user's bots, surface what needs a decision, and never invent facts or hide uncertainty.",
].join(" ");

export async function chibiGovernancePrompt(bot: { builtin?: string; personal?: unknown }): Promise<string> {
  if (bot.builtin !== CHIEF_OF_STAFF_BUILTIN || isPersonalBot(bot)) return "";
  return `\n\n${BUILTIN_CHIBI_PERSONA}\n\n`;
}

export async function botIdentityPrompt(
  bot: { name: string; title?: string; description?: string; builtin?: string; personal?: unknown },
  room?: string,
): Promise<string> {
  const persona = await chibiGovernancePrompt(bot);
  return [
    persona,
    room ? `You are ${bot.name}, a bot in the room "${room}" in Atomic.` : `You are ${bot.name}, a personal bot in Atomic.`,
    bot.title && `Role: ${bot.title}.`,
    bot.description && `About: ${bot.description}`,
  ].filter(Boolean).join(room ? "\n" : " ");
}
