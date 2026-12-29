// The Chats view: a messaging-app sidebar. Pinned bots and group chats sit
// in a grid of large avatars; below it, one row per other bot and group
// chat, newest activity first, with what was last said. Threads are picked
// inside the chat (the header's thread switcher). The Teams view keeps the tree.
import { Fragment, useEffect, useState } from "react";
import { useStore, type AppState, type Bot, type Group } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { SidebarDensity } from "@/lib/sidebar-preferences";
import { pinnedSidebarEntries } from "@/lib/sidebar-layout";
import { sortPinnedEntries, sortSidebarItems, type SidebarBotSort } from "@/lib/sidebar-bot-sort";
import { useSidebarBotSort } from "./SidebarBotSortMenu";
import { pinEntryKey } from "@/lib/pin-order";
import {
  conversationMatches,
  recentConversations,
  type RecentConversation,
} from "@/lib/recent-conversations";
import { formatConversationTime } from "@/lib/relative-time";
import { OwnerAvatar, pinnedEntryStatus, statusLabel, StatusDot } from "./SidebarChatAvatars";
import { PinnedGrid, PinnedTileMenu, PinOrderAnnouncer, pinMoveDirection, usePinOrder, type TileMenu } from "./SidebarPinnedGrid";
import { WorkingDots } from "./WorkingIndicator";
import { MIN_QUERY } from "./SearchResults";
import { useShowThreads } from "@/lib/thread-preferences";
import { openBotAction } from "@/lib/open-bot";

export { PINNED_GRID_LIMIT } from "./SidebarPinnedGrid";
const ROW_AVATAR = 40;
/** Compact density: a smaller avatar and a one-line row (see ConversationRow). */
const COMPACT_ROW_AVATAR = 30;
const RAIL_AVATAR = 44;

/** A row opens its bot on the main conversation and a room on its most recent
 * thread, through the same actions the thread tree uses. */
function openConversation(dispatch: ReturnType<typeof useStore>["dispatch"], conversation: RecentConversation, bot?: Bot) {
  if (conversation.kind === "bot" && bot) dispatch(openBotAction(bot));
  else if (conversation.active) dispatch({ type: "select", id: conversation.ownerId });
  else if (conversation.kind === "bot") dispatch({ type: "switchTask", botId: conversation.ownerId, threadId: conversation.threadId });
  else dispatch({ type: "switchGroupTask", groupId: conversation.ownerId, threadId: conversation.threadId });
}

function conversationLabel(conversation: RecentConversation, preview: string): string {
  const status = statusLabel(conversation);
  return [conversation.ownerName, status ?? preview, conversation.unread ? t("task.unread") : null].filter(Boolean).join(" · ");
}

function previewText(conversation: RecentConversation): string {
  return conversation.previewRole === "user" ? t("sidebar.preview.you", { text: conversation.preview }) : conversation.preview;
}

/** One bot or group chat: avatar, name, the latest thing said across its
 * threads, and when. Threads are chosen inside the chat, not here. */
export function ConversationRow({ conversation, current, bot, group, bots, onMenu, now, compact = false }: {
  conversation: RecentConversation;
  current: boolean;
  /** Compact density: tighter rows that keep the last message out of sight
   * unless the chat needs the person (waiting, working or queued). */
  compact?: boolean;
  bot?: Bot;
  group?: Group;
  bots: Bot[];
  onMenu: (event: { x: number; y: number }) => void;
  now: number;
}) {
  const { dispatch } = useStore();
  const { waiting, working, unread, queued } = conversation;
  const preview = previewText(conversation);
  const time = formatConversationTime(conversation.updatedAt, now);
  return (
    <button
      type="button"
      data-sidebar-conversation-row={conversation.ownerId}
      data-conversation-kind={conversation.kind}
      data-conversation-thread={conversation.threadId}
      aria-current={current ? "page" : undefined}
      aria-label={conversationLabel(conversation, preview)}
      onClick={() => openConversation(dispatch, conversation, bot)}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onMenu({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      }}
      className={cn(
        "flex w-full items-center rounded-lg pl-2 pr-2 text-left outline-none focus-visible:ring-1 focus-visible:ring-accent/60",
        compact ? "gap-2 py-1" : "gap-2.5 py-2",
        current ? "bg-raised/70" : "hover:bg-raised/40",
      )}
    >
      <span className="relative flex shrink-0">
        <OwnerAvatar bot={bot} group={group} bots={bots} size={compact ? COMPACT_ROW_AVATAR : ROW_AVATAR} />
        <StatusDot status={{ waiting, working, queued, unread: false }} size="sm" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className={cn("min-w-0 truncate text-[13.5px] text-ink", unread ? "font-semibold" : "font-medium")}>{conversation.ownerName}</span>
          {time && <span className={cn("shrink-0 text-[11px]", unread ? "text-accent" : "text-ink-secondary")}>{time}</span>}
        </span>
        {(!compact || waiting || working || queued) && <span className="flex items-center justify-between gap-2">
          {waiting ? (
            <span className="truncate text-[12px] font-medium text-warning">{t("sidebar.chats.waiting")}</span>
          ) : working ? (
            <span className="flex h-[1.5em] items-center" role="status">
              <WorkingDots size={3.5} />
              <span className="sr-only">{t("chat.activity.working")}</span>
            </span>
          ) : (
            <span className={cn("truncate text-[12px] leading-4", unread ? "text-ink" : "text-ink-secondary")}>{queued ? t("task.queued") : preview}</span>
          )}
          {unread && <span data-unread-dot className="size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
        </span>}
      </span>
      {compact && unread && !waiting && !working && !queued && <span data-unread-dot className="size-2 shrink-0 rounded-full bg-accent" aria-hidden="true" />}
    </button>
  );
}

/** Scroll the row of the bot or room whose thread the person asked to open
 * into view, as the tree does for its thread rows. */
function useRevealedConversation(reveal: AppState["revealThread"], bots: Bot[], groups: Group[]) {
  useEffect(() => {
    if (!reveal) return;
    const owns = (owner: { threadId: string; tasks?: Array<{ threadId: string }> }) =>
      owner.threadId === reveal.threadId || Boolean(owner.tasks?.some((task) => task.threadId === reveal.threadId));
    const ownerId = bots.find(owns)?.id ?? groups.find(owns)?.id;
    if (!ownerId) return;
    const row = document.querySelector<HTMLElement>(`[data-sidebar-conversation-row="${CSS.escape(ownerId)}"]`);
    row?.scrollIntoView({ block: "nearest" });
    // Only a new reveal scrolls; roster updates must not yank the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reveal]);
}

/** Recent is newest first, which is the list's own order; Alphabetical is
 * A-Z by name. Rows that tie keep the list's order. */
export function sortConversations(rows: readonly RecentConversation[], sort: SidebarBotSort): RecentConversation[] {
  if (sort !== "alphabetical") return [...rows];
  return sortSidebarItems(rows, sort, { name: (row) => row.ownerName, recency: (row) => row.updatedAt });
}

/** Bots and group chats are different things to talk to, so the list keeps
 * them apart: bots first, then group chats, each newest first. With only one
 * kind present there is nothing to tell apart, so no heading appears. */
export function conversationSections(rows: readonly RecentConversation[]): Array<{ kind: "bot" | "room"; label: string | null; rows: RecentConversation[] }> {
  const bots = rows.filter((conversation) => conversation.kind === "bot");
  const rooms = rows.filter((conversation) => conversation.kind === "room");
  const both = bots.length > 0 && rooms.length > 0;
  return [
    { kind: "bot" as const, label: both ? t("sidebar.section.bots") : null, rows: bots },
    { kind: "room" as const, label: both ? t("sidebar.section.channels") : null, rows: rooms },
  ].filter((section) => section.rows.length > 0);
}

export function SidebarChatsView({ density, query, onBotMenu, onRoomMenu }: {
  density: SidebarDensity;
  query: string;
  onBotMenu: (menu: { botId: string; x: number; y: number }) => void;
  onRoomMenu: (menu: { groupId: string; x: number; y: number }) => void;
}) {
  const { state, dispatch } = useStore();
  const showThreads = useShowThreads();
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const [tileMenu, setTileMenu] = useState<TileMenu | null>(null);
  const iconOnly = density === "icons";
  const q = query.trim();
  useRevealedConversation(state.revealThread, state.bots, state.groups);
  // A chosen sort orders the pinned tiles too; their drag order is kept and
  // comes back under Manual, and dragging is off while a sort is showing.
  // Manual keeps the list newest first, as it always was.
  const sort = useSidebarBotSort();
  const pinOrder = usePinOrder(sortPinnedEntries(pinnedSidebarEntries(state.bots, state.groups), sort), sort === "manual");
  const pinned = pinOrder.entries;
  const pinnedIds = new Set(pinned.map((entry) => entry.id));
  // Pinned bots and rooms sit in the grid (or the rail's top); the list does
  // not repeat them. Search hides the grid, so it looks through everyone.
  const all = recentConversations({
    bots: state.bots,
    groups: state.groups,
    queued: state.pendingQueued,
    untitled: t("task.newShort"),
    exclude: q && !iconOnly ? undefined : pinnedIds,
  });
  // A tile menu with nothing in it does not open.
  const openTileMenu = showThreads || !remoteClient ? setTileMenu : () => {};
  const sorted = sortConversations(all, sort);
  const matching = q ? sorted.filter((conversation) => conversationMatches(conversation, q)) : sorted;
  const now = Date.now();
  const botById = new Map(state.bots.map((bot) => [bot.id, bot]));
  const groupById = new Map(state.groups.map((group) => [group.id, group]));
  const isCurrent = (conversation: RecentConversation) =>
    state.activeView === "chat" && state.selectedId === conversation.ownerId;
  const menuFor = (conversation: RecentConversation) => (at: { x: number; y: number }) =>
    conversation.kind === "bot" ? onBotMenu({ botId: conversation.ownerId, ...at }) : onRoomMenu({ groupId: conversation.ownerId, ...at });

  if (iconOnly) {
    // The collapsed rail: pinned avatars, then every other bot and group
    // chat by its most recent activity.
    return (
      <div className="flex flex-col items-center gap-1" data-sidebar-chats-rail>
        {pinned.map((entry) => {
          const status = pinnedEntryStatus(entry, state.bots, state.pendingQueued);
          const name = entry.kind === "bot" ? entry.bot.name : entry.group.name;
          const selected = state.activeView === "chat" && state.selectedId === entry.id;
          return <button key={pinEntryKey(entry)} type="button" data-sidebar-pinned-tile={entry.id} title={name}
            aria-label={[name, statusLabel(status), status.unread ? t("task.unread") : null].filter(Boolean).join(" · ")}
            aria-current={selected ? "page" : undefined}
            onClick={() => dispatch(entry.kind === "bot" ? openBotAction(entry.bot) : { type: "select", id: entry.id })}
            onContextMenu={(event) => { event.preventDefault(); openTileMenu({ entry, x: event.clientX, y: event.clientY }); }}
            onKeyDown={(event) => { const direction = pinMoveDirection(event); if (direction !== null && pinOrder.movable(entry)) { event.preventDefault(); pinOrder.move(entry, direction); } }}
            className={cn("relative flex items-center justify-center rounded-md p-1.5", selected ? "bg-raised/70" : "hover:bg-raised/40")}>
            <OwnerAvatar bot={entry.kind === "bot" ? entry.bot : undefined} group={entry.kind === "room" ? entry.group : undefined} bots={state.bots} size={RAIL_AVATAR} />
            <StatusDot status={status} size="sm" />
          </button>;
        })}
        {pinned.length > 0 && all.length > 0 && <div className="my-1 h-px w-8 bg-hairline/50" aria-hidden="true" />}
        {conversationSections(sortConversations(all, sort)).flatMap((section, sectionIndex) => section.rows.map((conversation, rowIndex) => {
          const bot = conversation.kind === "bot" ? botById.get(conversation.ownerId) : undefined;
          const group = conversation.kind === "room" ? groupById.get(conversation.ownerId) : undefined;
          return <Fragment key={conversation.key}>
            {sectionIndex > 0 && rowIndex === 0 && <div data-sidebar-chats-divider className="my-1 h-px w-8 bg-hairline/50" aria-hidden="true" />}
            <button type="button" data-sidebar-conversation-row={conversation.ownerId} title={conversation.ownerName}
              aria-label={conversationLabel(conversation, previewText(conversation))}
              aria-current={isCurrent(conversation) ? "page" : undefined}
              onClick={() => openConversation(dispatch, conversation, bot)}
              onContextMenu={(event) => { event.preventDefault(); menuFor(conversation)({ x: event.clientX, y: event.clientY }); }}
              className={cn("relative flex items-center justify-center rounded-md p-1.5", isCurrent(conversation) ? "bg-raised/70" : "hover:bg-raised/40")}>
              <OwnerAvatar bot={bot} group={group} bots={state.bots} size={RAIL_AVATAR} />
              <StatusDot status={conversation} size="sm" />
            </button>
          </Fragment>;
        }))}
        {tileMenu && <PinnedTileMenu menu={tileMenu} order={pinOrder} onClose={() => setTileMenu(null)} />}
        <PinOrderAnnouncer order={pinOrder} />
      </div>
    );
  }

  return (
    <div className="flex flex-col" data-sidebar-chats>
      {!q && <PinnedGrid order={pinOrder} onMenu={openTileMenu} compact={density === "compact"} />}
      {conversationSections(matching).map((section) => (
        <div key={section.kind} data-sidebar-chats-section={section.kind}>
          {section.label && <div id={`sidebar-chats-${section.kind}`} className="px-2 pb-0.5 pt-2 text-[10.5px] font-medium uppercase tracking-[0.08em] text-ink-secondary">{section.label}</div>}
          <div role="list" {...(section.label ? { "aria-labelledby": `sidebar-chats-${section.kind}` } : { "aria-label": t("sidebar.chats.list") })} className="flex flex-col gap-0.5">
            {section.rows.map((conversation) => (
              <div role="listitem" key={conversation.key}>
                <ConversationRow conversation={conversation} current={isCurrent(conversation)} now={now} bots={state.bots} compact={density === "compact"}
                  bot={conversation.kind === "bot" ? botById.get(conversation.ownerId) : undefined}
                  group={conversation.kind === "room" ? groupById.get(conversation.ownerId) : undefined}
                  onMenu={menuFor(conversation)} />
              </div>
            ))}
          </div>
        </div>
      ))}
      {/* Past MIN_QUERY the message search below answers instead. An empty
          list under a full pinned grid is not "no conversations". */}
      {matching.length === 0 && (q ? q.length < MIN_QUERY : pinned.length === 0) && (
        <div className="px-3 py-6 text-center text-[13px] text-ink-secondary">
          {q ? t("sidebar.noMatch", { query: q }) : t("sidebar.chats.empty")}
        </div>
      )}
      {tileMenu && <PinnedTileMenu menu={tileMenu} order={pinOrder} onClose={() => setTileMenu(null)} />}
      <PinOrderAnnouncer order={pinOrder} />
    </div>
  );
}
