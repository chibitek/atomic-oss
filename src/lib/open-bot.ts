import type { Action } from "@/state/store";
import { openingThreadId, type OpeningCandidate } from "../../shared/opening-thread";

/** Opening a bot lands on the conversation the person used most recently,
 * on any device. Older ones are under History. */
export function openBotAction(bot: { id: string; threadId: string; tasks?: readonly OpeningCandidate[] }): Action {
  const latest = openingThreadId(bot);
  return latest && latest !== bot.threadId
    ? { type: "switchTask", botId: bot.id, threadId: latest }
    : { type: "select", id: bot.id };
}
