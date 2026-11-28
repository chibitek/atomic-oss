import { botIntroSummary } from "../../shared/bot-summary";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";

/** What a bot can do, in a sentence or two, under its name on an empty chat.
 * Never the persona markdown: that stays in the bot's Soul settings. */
export function BotIntroSummary({ bot }: { bot: Pick<Bot, "summary" | "description" | "title"> }) {
  return (
    <p data-bot-intro-summary className="max-w-[360px] text-[14px] text-ink-secondary">
      {botIntroSummary(bot) || t("chat.emptyPrompt")}
    </p>
  );
}
