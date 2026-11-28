// The order of the sidebar's pinned grid (desktop Chats view, the phone's
// pinned row). A pin's `pinnedAt` stamp is its place: oldest first, so a new
// pin lands at the end and unpinning drops the stamp with the pin. Reordering
// hands the moved pins' own stamps back out in the new order, so pins the
// request did not name (another viewer's, a hidden bot's) keep their places.

export type PinKind = "bot" | "room";
export interface PinRef { kind: PinKind; id: string }
export interface PinnedItem extends PinRef { pinnedAt?: number }

/** More than any sidebar holds; a bound on the request, not a product limit. */
export const MAX_PIN_ORDER = 500;

export function pinKey(ref: PinRef): string {
  return `${ref.kind}:${ref.id}`;
}

/** `{ order: [{ kind: "bot" | "room", id }] }`, each pin at most once. */
export function parsePinOrder(body: unknown): PinRef[] | { error: string } {
  const order = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).order : undefined;
  if (!Array.isArray(order)) return { error: "send { order: [{ kind, id }] }" };
  if (order.length > MAX_PIN_ORDER) return { error: `order must list at most ${MAX_PIN_ORDER} pins` };
  const refs: PinRef[] = [];
  const seen = new Set<string>();
  for (const entry of order) {
    const { kind, id } = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    if ((kind !== "bot" && kind !== "room") || typeof id !== "string" || !id) {
      return { error: "each pin must be { kind: \"bot\" | \"room\", id }" };
    }
    const ref = { kind, id } as PinRef;
    if (seen.has(pinKey(ref))) return { error: "a pin is listed twice" };
    seen.add(pinKey(ref));
    refs.push(ref);
  }
  return refs;
}

/** Stamps for `items`, given in their new order: the same stamps, sorted, so
 * the group keeps its place among pins it does not include. Missing or equal
 * stamps (pins from before the stamp existed) are spread to be strictly
 * increasing, and the last stays before `now` so a later pin still lands
 * after them. */
export function reorderedPinStamps(items: ReadonlyArray<{ pinnedAt?: number }>, now: number): number[] {
  const stamps = items
    .map((item) => item.pinnedAt)
    .filter((stamp): stamp is number => typeof stamp === "number" && Number.isFinite(stamp))
    .sort((a, b) => a - b);
  while (stamps.length < items.length) stamps.push((stamps.at(-1) ?? now - items.length) + 1);
  for (let i = 1; i < stamps.length; i++) stamps[i] = Math.max(stamps[i], stamps[i - 1] + 1);
  const overshoot = stamps.length ? stamps.at(-1)! - (now - 1) : 0;
  return overshoot > 0 ? stamps.map((stamp) => stamp - overshoot) : stamps;
}

/** The writes a reorder needs: each named pin whose stamp changes. `pinned`
 * is every pin the viewer may see; a name outside it is refused, so an id
 * the viewer cannot see answers exactly like one that does not exist. */
export function planPinOrder(
  pinned: readonly PinnedItem[],
  order: readonly PinRef[],
  now: number,
): { writes: Array<PinRef & { pinnedAt: number }> } | { error: string } {
  const byKey = new Map(pinned.map((item) => [pinKey(item), item]));
  const items: PinnedItem[] = [];
  for (const ref of order) {
    const item = byKey.get(pinKey(ref));
    if (!item) return { error: `no pinned ${ref.kind === "bot" ? "bot" : "room"} ${ref.id}` };
    items.push(item);
  }
  const stamps = reorderedPinStamps(items, now);
  const writes = items
    .map((item, index) => ({ kind: item.kind, id: item.id, pinnedAt: stamps[index] }))
    .filter((write, index) => items[index].pinnedAt !== write.pinnedAt);
  return { writes };
}
