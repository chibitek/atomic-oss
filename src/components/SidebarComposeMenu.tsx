// The sidebar header's two creation controls. Compose starts a new
// conversation with a bot or a group chat; "More" keeps everything the old
// "+" menu offered (new bot, group chat, team, templates, archived bots).
import { forwardRef, useState, type ReactNode } from "react";
import { Archive, Bot as BotIcon, Clapperboard, FolderPlus, Library, MoreHorizontal, SquarePen, Users } from "lucide-react";
import { useStore, type Bot, type Group } from "@/state/store";
import { cn } from "@/lib/cn";
import { landingBotFirst } from "@/lib/default-bot";
import { t } from "@/lib/i18n";
import { BotAvatar } from "./Avatar";
import { StackedMauses } from "./SidebarRoomAvatar";
import { navigateThreadMenu } from "./BotProjects";
import { ShortcutHint } from "./ShortcutHint";
import { useShowThreads } from "@/lib/thread-preferences";
import { openBotAction } from "@/lib/open-bot";
import { useWatchAlongAccess } from "./watch/start-watch";
import { openWatchVideoDialog } from "./watch/WatchVideoDialog";

// Menus opened from the sidebar header anchor to a sidebar docked against
// the window's left edge, so they hang at the button's left edge and grow
// right, into the window. Right-anchoring pushes them off the left edge of
// the screen in comfortable and compact density.
export const sidebarHeaderMenuClass =
  "absolute left-0 top-full z-40 mt-1 overflow-hidden rounded-xl border border-hairline/50 bg-menu py-1.5 shadow-2xl shadow-black/60";

/** Bots then group chats, filtered by name (and a bot's title). Hidden bots
 * and bot-to-bot direct messages are not places to start a conversation. */
export function composeTargets(bots: Bot[], groups: Group[], query: string) {
  const needle = query.trim().toLowerCase();
  const match = (...texts: Array<string | undefined>) => !needle || texts.some((text) => text?.toLowerCase().includes(needle));
  return {
    // The Chief of Staff leads, so Enter on an empty search opens it.
    bots: landingBotFirst(bots.filter((bot) => !bot.hidden && match(bot.name, bot.title))),
    groups: groups.filter((group) => !group.dm && match(group.name)),
  };
}

function Popover({ className, children, onClose }: { className?: string; children: ReactNode; onClose: () => void }) {
  return (
    <>
      <div className="fixed inset-0 z-30" onMouseDown={onClose} />
      <div
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); onClose(); }
        }}
        className={cn(sidebarHeaderMenuClass, className)}
      >
        {children}
      </div>
    </>
  );
}

export function SidebarComposeButton({ buttonClassName }: { buttonClassName: string }) {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  const watchAlong = useWatchAlongAccess();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const close = () => { setOpen(false); setQuery(""); };
  const { bots, groups } = composeTargets(state.bots, state.groups, query);
  const start = (target: { kind: "bot"; id: string } | { kind: "room"; id: string }) => {
    // With thread browsing off, a bot or room is one conversation: open it.
    if (!showThreads) {
      const bot = target.kind === "bot" ? state.bots.find((candidate) => candidate.id === target.id) : undefined;
      dispatch(bot ? openBotAction(bot) : { type: "select", id: target.id });
    }
    else if (target.kind === "bot") dispatch({ type: "newTask", botId: target.id });
    else dispatch({ type: "newGroupTask", groupId: target.id });
    close();
  };
  const openGroup = groups.find((group) => !showThreads || !(group.working || group.busyBotId));
  const first = bots[0] ? { kind: "bot" as const, id: bots[0].id } : openGroup ? { kind: "room" as const, id: openGroup.id } : null;
  const rowClass = "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[14px] text-ink hover:bg-raised/70 disabled:cursor-default disabled:opacity-40";
  return (
    <div className="relative">
      <button
        type="button"
        data-sidebar-compose
        onClick={() => (open ? close() : setOpen(true))}
        aria-label={t("sidebar.chats.newConversation")}
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t("sidebar.chats.newConversation")}
        className={buttonClassName}
      >
        <SquarePen size={19} strokeWidth={2} />
      </button>
      {open && (
        <Popover onClose={close} className="w-72">
          <div role="dialog" aria-label={t("sidebar.chats.newConversation")}>
            <div className="px-2.5 pb-1.5 pt-0.5">
              <input
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing && first) {
                    event.preventDefault();
                    start(first);
                  }
                }}
                placeholder={t("sidebar.compose.search")}
                aria-label={t("sidebar.compose.search")}
                className="w-full rounded-lg bg-raised/70 px-2.5 py-1.5 text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none focus:ring-1 focus:ring-accent/60"
              />
            </div>
            <div className="flex max-h-80 flex-col gap-0.5 overflow-y-auto px-1.5" onKeyDown={navigateThreadMenu}>
              {bots.length > 0 && <div className="px-2 pb-0.5 pt-1 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{t("sidebar.section.bots")}</div>}
              {bots.map((bot) => (
                <button key={bot.id} type="button" data-compose-target={bot.id} onClick={() => start({ kind: "bot", id: bot.id })} className={rowClass}>
                  <BotAvatar bot={bot} state="happy" size={28} animated={false} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{bot.name}</span>
                    {bot.title.trim() && <span className="block truncate text-[11px] text-ink-secondary">{bot.title}</span>}
                  </span>
                </button>
              ))}
              {groups.length > 0 && <div className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{t("sidebar.section.channels")}</div>}
              {groups.map((group) => {
                const busy = showThreads && Boolean(group.working || group.busyBotId);
                const members = group.memberIds.map((id) => state.bots.find((bot) => bot.id === id)).filter((bot): bot is Bot => Boolean(bot));
                return (
                  <button key={group.id} type="button" data-compose-target={group.id} disabled={busy} title={busy ? t("task.newBusy") : undefined}
                    onClick={() => start({ kind: "room", id: group.id })} className={rowClass}>
                    <StackedMauses members={members} size={28} />
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                  </button>
                );
              })}
              {bots.length === 0 && groups.length === 0 && (
                <div className="px-2 py-4 text-center text-[13px] text-ink-secondary">{t("sidebar.compose.empty")}</div>
              )}
            </div>
            {watchAlong && (
              <div className="mt-1 border-t border-hairline/40 px-1.5 pt-1">
                <button type="button" data-compose-watch onClick={() => { close(); openWatchVideoDialog(); }} className={rowClass}>
                  <Clapperboard size={16} className="mx-1.5 text-ink-secondary" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{t("watch.entry.menu")}</span>
                </button>
              </div>
            )}
          </div>
        </Popover>
      )}
    </div>
  );
}

/** Everything the old "+" menu held, behind "More". The ref is the focus
 * return target for the team library panel. */
export const SidebarNewMenu = forwardRef<HTMLButtonElement, {
  buttonClassName: string;
  archivedCount: number;
  onNewBot: () => void;
  onNewRoom: () => void;
  onNewTeam: () => void;
  onTemplates: () => void;
  onArchived: () => void;
}>(function SidebarNewMenu({ buttonClassName, archivedCount, onNewBot, onNewRoom, onNewTeam, onTemplates, onArchived }, ref) {
  const [open, setOpen] = useState(false);
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const item = (icon: ReactNode, label: ReactNode, onSelect: () => void) => (
    <button
      type="button"
      role="menuitem"
      onClick={() => { setOpen(false); onSelect(); }}
      className="flex w-full items-center gap-3 px-3.5 py-2 text-left text-[14px] text-ink hover:bg-raised/70"
    >
      {icon}
      {label}
    </button>
  );
  const label = remoteClient ? t("sidebar.new") : t("sidebar.newOrShare");
  return (
    <div className="relative">
      <button
        ref={ref}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        title={label}
        className={buttonClassName}
      >
        <MoreHorizontal size={20} strokeWidth={2} />
      </button>
      {open && (
        <Popover onClose={() => setOpen(false)} className="w-52">
          <div role="menu" aria-label={label} onKeyDown={navigateThreadMenu}>
            {item(<BotIcon size={16} className="text-ink-secondary" />, <><span className="flex-1">{t("sidebar.newBot")}</span><ShortcutHint id="new-bot" /></>, onNewBot)}
            {item(<Users size={16} className="text-ink-secondary" />, t("sidebar.newChannel.title"), onNewRoom)}
            {!remoteClient && item(<FolderPlus size={16} className="text-ink-secondary" />, t("team.create"), onNewTeam)}
            {!remoteClient && item(<Library size={16} className="text-ink-secondary" />, t("sidebar.teamLibrary"), onTemplates)}
            {!remoteClient && archivedCount > 0 && item(
              <Archive size={16} className="text-ink-secondary" />,
              <><span className="flex-1">{t("sidebar.archived.title")}</span><span className="text-[11.5px] text-ink-secondary">{archivedCount}</span></>,
              onArchived,
            )}
          </div>
        </Popover>
      )}
    </div>
  );
});
