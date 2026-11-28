// The small "Private" badge on the Private Bot and its conversations
// (shared/personal-bot.ts): the person's own bot, on their own AI accounts.
import { UserRound } from "lucide-react";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

export function PersonalBadge({ className }: { className?: string }) {
  return (
    <span
      data-personal-badge
      title={t("personalBot.badgeHint")}
      className={cn("inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-1.5 py-px text-[10.5px] font-medium leading-4 text-accent", className)}
    >
      <UserRound size={10} aria-hidden />
      {t("personalBot.badge")}
    </span>
  );
}
