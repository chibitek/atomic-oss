// Whether a bot can run on a local model (Ollama, LM Studio, ...) through a
// given engine, in the bot's model picker. Local models are not an engine of
// their own: each engine that can run them lists them as its Local rows. A
// row the bot cannot use is shown greyed with one plain line, never hidden,
// and an engine that runs no local models points at the ones that do.
import type { LocaleKey } from "@/locales";
import type { InstanceInfo } from "@/state/store";

type EngineLike = Pick<InstanceInfo, "instanceId" | "displayName" | "capabilities" | "snapshot" | "models">;

/** The Chief of Staff, Chibi and Orchestrator bots hand work to teammates on
 * every turn, so their engine must be able to reach them. */
export function botMustDelegate(bot: { chiefOfStaff?: boolean; builtin?: string; tier?: string }): boolean {
  return Boolean(bot.chiefOfStaff) || bot.builtin === "chibi" || bot.tier === "orchestrator";
}

/** Why this bot cannot run a local model on this engine; undefined when it can. */
export function localModelBlock(bot: { chiefOfStaff?: boolean; builtin?: string; tier?: string }, engine: Pick<EngineLike, "capabilities">): LocaleKey | undefined {
  if (engine.capabilities?.chatOnly === true) return "model.localBlocked.chatOnly";
  if (botMustDelegate(bot) && engine.capabilities?.agentsMcp !== true) return "model.localBlocked.delegate";
  return undefined;
}

/** Engines here that list local models and this bot can use, by name. */
export function enginesRunningLocalModels(
  bot: { chiefOfStaff?: boolean; builtin?: string; tier?: string },
  engines: readonly EngineLike[],
): string[] {
  return engines.filter((engine) => engine.snapshot.state === "available" && engine.models.options.some((option) => option.custom && option.id.includes("::"))
    && !localModelBlock(bot, engine)).map((engine) => engine.displayName);
}
