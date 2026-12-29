// The Chats view's pinned grid: large avatars for pinned bots and group
// chats, Chibi first. Drag a tile to a new place, press Alt with an arrow
// key, or use the tile menu's Move left / Move right; the new order is saved
// on the server (PUT /api/pins/order) and announced to screen readers. The
// grid shows the order it asked for until the server's pins catch up, so a
// drop never snaps back. Every handler reads the one `entries` array the
// grid renders.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, ChevronUp, PinOff, SquarePen } from "lucide-react";
import { api, useStore, type Bot, type Group } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { PinnedSidebarEntry, SectionDropPlace } from "@/lib/sidebar-layout";
import { dropPlace, fixedPin, movedPinKeys, orderedPins, pinEntryKey, pinOrderBody, placedPinKeys } from "@/lib/pin-order";
import { OwnerAvatar, pinnedEntryStatus, statusLabel, StatusDot, type Status } from "./SidebarChatAvatars";
import { navigateThreadMenu } from "./BotProjects";
import { useShowThreads } from "@/lib/thread-preferences";
import { openBotAction } from "@/lib/open-bot";

/** Nine tiles fill three rows; the tenth slot is "+N". */
export const PINNED_GRID_LIMIT = 9;
const TILE_AVATAR = 58;
/** Compact density: the same three columns with smaller avatars and padding. */
const COMPACT_TILE_AVATAR = 40;
const LONG_PRESS_MS = 500;
const PIN_DRAG_TYPE = "application/x-atomic-pinned-tile";

type Entry = PinnedSidebarEntry<Bot, Group>;
export type TileMenu = { entry: Entry; x: number; y: number };

export interface PinOrder {
  /** The grid's order: what is drawn and what every move reads. */
  entries: Entry[];
  /** This tile can be dragged or moved (never Chibi, never on a remote client). */
  movable(entry: Entry): boolean;
  canMove(entry: Entry, direction: -1 | 1): boolean;
  move(entry: Entry, direction: -1 | 1): void;
  drop(fromKey: string, overKey: string, place: SectionDropPlace): void;
  announcement: string;
}

/** Reordering state for the pinned tiles, shared by the grid and the rail. */
/** reorderAllowed is false while a sort other than Manual orders the tiles. */
export function usePinOrder(pinned: Entry[], reorderAllowed = true): PinOrder {
  const { dispatch } = useStore();
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const [pending, setPending] = useState<string[] | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const entries = orderedPins(pinned, pending);
  const natural = pinned.filter((entry) => !fixedPin(entry)).map(pinEntryKey);
  const naturalKey = natural.join("\n");
  useEffect(() => {
    if (!pending) return;
    // Caught up once the server's order agrees on every pin both still have.
    const server = naturalKey ? naturalKey.split("\n") : [];
    const shared = server.filter((key) => pending.includes(key));
    if (shared.join("\n") === pending.filter((key) => server.includes(key)).join("\n")) setPending(null);
  }, [naturalKey, pending]);
  const reorderable = reorderAllowed && !remoteClient && natural.length > 1;
  const commit = (keys: string[] | null, moved: Entry) => {
    if (!keys) return;
    setPending(keys);
    const next = orderedPins(pinned, keys);
    const name = moved.kind === "bot" ? moved.bot.name : moved.group.name;
    const position = next.findIndex((entry) => pinEntryKey(entry) === pinEntryKey(moved)) + 1;
    setAnnouncement(t("sidebar.section.moved", { name, position, count: next.length }));
    api("/api/pins/order", { method: "PUT", body: JSON.stringify(pinOrderBody(keys)) }).catch((error: unknown) => {
      setPending(null);
      dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) });
    });
  };
  const movable = (entry: Entry) => reorderable && !fixedPin(entry);
  return {
    entries,
    movable,
    canMove: (entry, direction) => movable(entry) && movedPinKeys(entries, pinEntryKey(entry), direction) !== null,
    move: (entry, direction) => movable(entry) && commit(movedPinKeys(entries, pinEntryKey(entry), direction), entry),
    drop: (fromKey, overKey, place) => {
      const moved = entries.find((entry) => pinEntryKey(entry) === fromKey);
      if (moved && movable(moved)) commit(placedPinKeys(entries, fromKey, overKey, place), moved);
    },
    announcement,
  };
}

/** Right-click or long-press on a pinned tile: what a pin is for, and where it sits. */
export function PinnedTileMenu({ menu, order, onClose }: { menu: TileMenu; order: PinOrder; onClose: () => void }) {
  const { dispatch } = useStore();
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const showThreads = useShowThreads();
  const ref = useRef<HTMLDivElement>(null);
  const name = menu.entry.kind === "bot" ? menu.entry.bot.name : menu.entry.group.name;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const { width, height } = element.getBoundingClientRect();
    element.style.top = `${Math.max(8, Math.min(menu.y, window.innerHeight - height - 8))}px`;
    element.style.left = `${Math.max(8, Math.min(menu.x, window.innerWidth - width - 8))}px`;
  });
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.querySelector<HTMLButtonElement>("button:not([disabled])")?.focus();
    const onDown = (event: MouseEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest("[data-pinned-tile-menu]")) onClose();
    };
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("blur", onClose);
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose]);
  const newConversation = () => {
    if (menu.entry.kind === "bot") dispatch({ type: "newTask", botId: menu.entry.bot.id });
    else dispatch({ type: "newGroupTask", groupId: menu.entry.group.id });
    onClose();
  };
  const unpin = () => {
    if (menu.entry.kind === "bot") dispatch({ type: "updateBot", botId: menu.entry.bot.id, patch: { pinned: false } });
    else dispatch({ type: "patchGroup", groupId: menu.entry.group.id, patch: { pinned: false } });
    onClose();
  };
  const move = (direction: -1 | 1) => {
    order.move(menu.entry, direction);
    onClose();
  };
  const roomBusy = menu.entry.kind === "room" && Boolean(menu.entry.group.working || menu.entry.group.busyBotId);
  const itemClass = "flex w-full items-center gap-3 px-3.5 py-2 text-left text-[14px] text-ink hover:bg-raised/70 disabled:cursor-default disabled:opacity-40";
  return createPortal(
    <div ref={ref} data-pinned-tile-menu data-sidebar role="menu" aria-label={t("sidebar.bot.actions", { name })}
      onKeyDown={navigateThreadMenu} style={{ top: menu.y, left: menu.x }}
      className="fixed z-40 w-[228px] overflow-hidden rounded-xl border border-hairline/50 bg-menu py-1.5 shadow-2xl shadow-black/60">
      {showThreads && <button type="button" role="menuitem" disabled={roomBusy} title={roomBusy ? t("task.newBusy") : undefined} onClick={newConversation} className={itemClass}>
        <SquarePen size={16} className="text-ink-secondary" />{t("sidebar.chats.newConversation")}
      </button>}
      {order.movable(menu.entry) && <>
        <button type="button" role="menuitem" data-pin-move="left" disabled={!order.canMove(menu.entry, -1)} onClick={() => move(-1)} className={itemClass}>
          <ArrowLeft size={16} className="text-ink-secondary" />{t("sidebar.chats.moveLeft")}
        </button>
        <button type="button" role="menuitem" data-pin-move="right" disabled={!order.canMove(menu.entry, 1)} onClick={() => move(1)} className={itemClass}>
          <ArrowRight size={16} className="text-ink-secondary" />{t("sidebar.chats.moveRight")}
        </button>
      </>}
      {/* Chibi, the built-in orchestrator, is always the first pinned tile. */}
      {menu.entry.kind === "bot" && menu.entry.bot.builtin
        ? <div role="note" className="px-3.5 py-1.5 text-[12px] leading-snug text-ink-secondary">{t("sidebar.bot.builtinChibi")}</div>
        : !remoteClient && <button type="button" role="menuitem" onClick={unpin} className={itemClass}>
          <PinOff size={16} className="text-ink-secondary" />{t("sidebar.bot.unpin")}
        </button>}
    </div>,
    document.body,
  );
}

/** Long-press opens the tile menu on touch; the click that ends the press
 * must not also open the conversation. */
function useLongPress(onLongPress: (x: number, y: number) => void) {
  const timer = useRef<number | null>(null);
  const fired = useRef(false);
  const clear = () => {
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  return {
    consumeClick: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
    handlers: {
      onPointerDown: (event: React.PointerEvent) => {
        fired.current = false;
        if (event.pointerType !== "touch") return;
        const { clientX, clientY } = event;
        clear();
        timer.current = window.setTimeout(() => {
          fired.current = true;
          onLongPress(clientX, clientY);
        }, LONG_PRESS_MS);
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
    },
  };
}

/** Alt with an arrow key moves a tile: left and up are earlier. */
export function pinMoveDirection(event: { altKey: boolean; key: string }): -1 | 1 | null {
  if (!event.altKey) return null;
  if (event.key === "ArrowLeft" || event.key === "ArrowUp") return -1;
  if (event.key === "ArrowRight" || event.key === "ArrowDown") return 1;
  return null;
}

type DropTarget = { key: string; place: SectionDropPlace };

function PinnedTile({ entry, selected, status, bots, order, drag, onMenu, compact }: {
  entry: Entry;
  compact: boolean;
  selected: boolean;
  status: Status;
  bots: Bot[];
  order: PinOrder;
  drag: { dragging: string | null; target: DropTarget | null; start(key: string): void; over(target: DropTarget): void; end(): void };
  onMenu: (menu: TileMenu) => void;
}) {
  const { dispatch } = useStore();
  const key = pinEntryKey(entry);
  const name = entry.kind === "bot" ? entry.bot.name : entry.group.name;
  const press = useLongPress((x, y) => onMenu({ entry, x, y }));
  const label = [name, statusLabel(status), status.unread ? t("task.unread") : null].filter(Boolean).join(" · ");
  const movable = order.movable(entry);
  const target = drag.target?.key === key && drag.dragging !== key ? drag.target.place : null;
  return (
    <button
      type="button"
      data-sidebar-pinned-tile={entry.id}
      data-pin-dragging={drag.dragging === key ? "" : undefined}
      aria-label={label}
      aria-current={selected ? "page" : undefined}
      aria-keyshortcuts={movable ? "Alt+ArrowLeft Alt+ArrowRight" : undefined}
      aria-describedby={movable ? "sidebar-pinned-reorder-hint" : undefined}
      title={name}
      draggable={movable}
      onDragStart={(event) => {
        if (!movable) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(PIN_DRAG_TYPE, key);
        drag.start(key);
      }}
      onDragOver={(event) => {
        if (!drag.dragging || !event.dataTransfer.types.includes(PIN_DRAG_TYPE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
        drag.over({ key, place: dropPlace(event.clientX, event.currentTarget.getBoundingClientRect()) });
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes(PIN_DRAG_TYPE)) return;
        event.preventDefault();
        const from = event.dataTransfer.getData(PIN_DRAG_TYPE) || drag.dragging;
        if (from) order.drop(from, key, dropPlace(event.clientX, event.currentTarget.getBoundingClientRect()));
        drag.end();
      }}
      onDragEnd={drag.end}
      onClick={() => {
        if (press.consumeClick()) return;
        dispatch(entry.kind === "bot" ? openBotAction(entry.bot) : { type: "select", id: entry.id });
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        onMenu({ entry, x: event.clientX, y: event.clientY });
      }}
      onKeyDown={(event) => {
        const direction = pinMoveDirection(event);
        if (direction !== null && movable) {
          event.preventDefault();
          order.move(entry, direction);
          return;
        }
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        onMenu({ entry, x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 });
      }}
      {...press.handlers}
      className={cn(
        "group relative flex min-w-0 select-none flex-col items-center rounded-xl px-1 outline-none focus-visible:ring-1 focus-visible:ring-accent/60",
        compact ? "gap-1 pb-1 pt-1" : "gap-1.5 pb-1.5 pt-2",
        selected ? "bg-raised/70" : "hover:bg-raised/40",
        drag.dragging === key && "opacity-40",
      )}
    >
      {target && <span aria-hidden="true" data-pin-drop={target}
        className={cn("absolute inset-y-2 w-0.5 rounded-full bg-accent", target === "before" ? "-left-0.5" : "-right-0.5")} />}
      <span className={cn("relative flex rounded-full", selected && "ring-2 ring-accent ring-offset-2 ring-offset-panel")}>
        <OwnerAvatar bot={entry.kind === "bot" ? entry.bot : undefined} group={entry.kind === "room" ? entry.group : undefined} bots={bots} size={compact ? COMPACT_TILE_AVATAR : TILE_AVATAR} />
        <StatusDot status={status} size="lg" />
      </span>
      <span className={cn("w-full truncate text-center leading-4", compact ? "text-[11px]" : "text-[12px]", status.unread || selected ? "font-semibold text-ink" : "text-ink-secondary")}>{name}</span>
    </button>
  );
}

export function PinnedGrid({ order, onMenu, compact = false }: { order: PinOrder; onMenu: (menu: TileMenu) => void; compact?: boolean }) {
  const { state } = useStore();
  const [expanded, setExpanded] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  const { entries } = order;
  if (entries.length === 0) return null;
  const drag = {
    dragging, target,
    start: (key: string) => setDragging(key),
    over: (next: DropTarget) => setTarget((current) => current?.key === next.key && current.place === next.place ? current : next),
    end: () => { setDragging(null); setTarget(null); },
  };
  const overflow = entries.length > PINNED_GRID_LIMIT;
  const shown = overflow && !expanded ? entries.slice(0, PINNED_GRID_LIMIT) : entries;
  const hidden = entries.length - shown.length;
  return (
    <div role="group" aria-label={t("sidebar.section.pinned")} data-sidebar-pinned-grid className="grid grid-cols-3 gap-x-1 gap-y-1 px-1 pb-2">
      {shown.map((entry) => (
        <PinnedTile key={pinEntryKey(entry)} entry={entry} bots={state.bots} order={order} drag={drag} onMenu={onMenu} compact={compact}
          selected={state.activeView === "chat" && state.selectedId === entry.id}
          status={pinnedEntryStatus(entry, state.bots, state.pendingQueued)} />
      ))}
      {overflow && (
        <button type="button" aria-expanded={expanded} onClick={() => setExpanded((open) => !open)}
          aria-label={expanded ? t("sidebar.chats.showFewerPinned") : t("sidebar.chats.morePinned", { count: hidden })}
          className={cn("flex min-w-0 flex-col items-center rounded-xl px-1 text-ink-secondary outline-none hover:bg-raised/40 hover:text-ink focus-visible:ring-1 focus-visible:ring-accent/60", compact ? "gap-1 pb-1 pt-1" : "gap-1.5 pb-1.5 pt-2")}>
          <span className="flex items-center justify-center rounded-full bg-raised text-[15px] font-semibold" style={{ width: compact ? COMPACT_TILE_AVATAR : TILE_AVATAR, height: compact ? COMPACT_TILE_AVATAR : TILE_AVATAR }}>
            {expanded ? <ChevronUp size={20} aria-hidden="true" /> : `+${hidden}`}
          </span>
          <span className="w-full truncate text-center text-[12px] leading-4">{expanded ? t("sidebar.chats.showFewer") : t("sidebar.chats.more")}</span>
        </button>
      )}
    </div>
  );
}

/** The live region that says where a moved pin landed, and the hint every
 * movable tile points at. Rendered once, outside the grid, so it survives
 * search hiding the grid. */
export function PinOrderAnnouncer({ order }: { order: PinOrder }) {
  return (
    <>
      <span id="sidebar-pinned-reorder-hint" className="sr-only">{t("sidebar.chats.reorderHint")}</span>
      <div role="status" aria-live="polite" data-pin-order-announcement className="sr-only">{order.announcement}</div>
    </>
  );
}
