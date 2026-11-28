// Reordering the Chats view's pinned grid. The grid's order is the pins'
// `pinnedAt` stamps (sidebar-layout.ts); PUT /api/pins/order hands the stamps
// back out in a new order (server/pin-order.ts). Chibi, the built-in
// orchestrator, is always the first tile and never moves.
import { moveSection, placeSection, type PinnedSidebarEntry, type SectionDropPlace } from "./sidebar-layout";

type Entry = PinnedSidebarEntry<{ builtin?: string }, unknown>;

export function pinEntryKey(entry: { kind: "bot" | "room"; id: string }): string {
  return `${entry.kind}:${entry.id}`;
}

export function fixedPin(entry: Entry): boolean {
  return entry.kind === "bot" && entry.bot.builtin === "chibi";
}

/** `entries` in the order `keys` names; entries `keys` does not name (a pin
 * that arrived meanwhile) follow in their own order. */
export function orderedPins<E extends Entry>(entries: E[], keys: readonly string[] | null): E[] {
  if (!keys) return entries;
  const rank = new Map(keys.map((key, index) => [key, index]));
  const fixed = entries.filter(fixedPin);
  const rest = entries.filter((entry) => !fixedPin(entry)).map((entry, index) => ({ entry, index }));
  const place = (item: { entry: E; index: number }) => rank.get(pinEntryKey(item.entry)) ?? keys.length + item.index;
  return [...fixed, ...rest.sort((a, b) => place(a) - place(b)).map((item) => item.entry)];
}

/** The movable keys after moving `key` one place, or null when it cannot move. */
export function movedPinKeys(entries: Entry[], key: string, direction: -1 | 1): string[] | null {
  const keys = entries.filter((entry) => !fixedPin(entry)).map(pinEntryKey);
  const next = moveSection(keys, key, direction);
  return next === keys ? null : next;
}

/** The movable keys after dropping `from` before or after `over`. A drop on
 * Chibi's tile lands just after it. */
export function placedPinKeys(entries: Entry[], from: string, over: string, place: SectionDropPlace): string[] | null {
  const keys = entries.filter((entry) => !fixedPin(entry)).map(pinEntryKey);
  const target = keys.includes(over) ? over : keys[0];
  if (!target || !keys.includes(from)) return null;
  const next = placeSection(keys, from, target, keys.includes(over) ? place : "before");
  return next.every((key, index) => key === keys[index]) ? null : next;
}

/** The request body for PUT /api/pins/order. */
export function pinOrderBody(keys: readonly string[]): { order: Array<{ kind: "bot" | "room"; id: string }> } {
  return {
    order: keys.map((key) => {
      const split = key.indexOf(":");
      return { kind: key.slice(0, split) as "bot" | "room", id: key.slice(split + 1) };
    }),
  };
}

/** Where a drag over a tile would drop: its left half is before it. */
export function dropPlace(clientX: number, rect: { left: number; width: number }): SectionDropPlace {
  return clientX < rect.left + rect.width / 2 ? "before" : "after";
}
