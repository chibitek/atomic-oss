// What the Chats view's tiles and rows share: one status per avatar, its dot,
// and a bot's or room's avatar.
import type { AppState, Bot, Group } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { stateForBot } from "@/lib/mascot";
import type { PinnedSidebarEntry } from "@/lib/sidebar-layout";
import { BotAvatar } from "./Avatar";
import { StackedMauses } from "./SidebarRoomAvatar";
import { sidebarBotActivityTasks } from "./SidebarBotActivity";

export type Status = { waiting: boolean; working: boolean; queued: boolean; unread: boolean };

/** One status per avatar, most urgent first: the same colors and the same
 * reading as the tree's bot rows. */
export function pinnedEntryStatus(entry: PinnedSidebarEntry<Bot, Group>, bots: Bot[], queued: AppState["pendingQueued"]): Status {
  if (entry.kind === "bot") {
    const { bot } = entry;
    const tasks = sidebarBotActivityTasks(bot, queued);
    const waiting = bot.activity === "waiting-on-you" || tasks.some((task) => task.activity === "waiting-on-you");
    const working = !waiting && (Boolean(bot.busy) || tasks.some((task) => task.busy || task.activity === "working"));
    return { waiting, working, queued: tasks.some((task) => task.queued), unread: bot.unread || tasks.some((task) => task.unread) };
  }
  const { group } = entry;
  const waiting = bots.find((bot) => bot.id === group.busyBotId)?.activity === "waiting-on-you";
  return {
    waiting,
    working: !waiting && Boolean(group.working || group.busyBotId),
    queued: false,
    unread: group.unread,
  };
}

export function statusLabel(status: Status): string | null {
  if (status.waiting) return t("sidebar.chats.waiting");
  if (status.working) return t("chat.activity.working");
  if (status.queued) return t("task.queued");
  return null;
}

export function StatusDot({ status, size }: { status: Status; size: "sm" | "lg" }) {
  const tone = status.waiting ? "bg-warning" : status.working ? "bg-success" : status.queued ? "bg-ink-secondary" : status.unread ? "bg-accent" : null;
  if (!tone) return null;
  return <span aria-hidden="true" data-status-dot={status.waiting ? "waiting" : status.working ? "working" : status.queued ? "queued" : "unread"}
    className={cn("absolute rounded-full border-2 border-panel", tone, size === "lg" ? "bottom-0.5 right-0.5 size-3.5" : "-bottom-0.5 -right-0.5 size-3")} />;
}

function roomMembers(group: Group, bots: Bot[]): Bot[] {
  return group.memberIds.map((id) => bots.find((bot) => bot.id === id)).filter((bot): bot is Bot => Boolean(bot));
}

export function OwnerAvatar({ bot, group, bots, size }: { bot?: Bot; group?: Group; bots: Bot[]; size: number }) {
  if (bot) return <BotAvatar bot={bot} state={stateForBot(bot)} size={size} animated={Boolean(bot.busy)} />;
  if (group) return <StackedMauses members={roomMembers(group, bots)} size={size} />;
  return null;
}
