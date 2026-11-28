// Keyed diff for the message list: which rendered nodes to keep, which to
// rebuild, which to drop. Keeping nodes is what stops scroll position and text
// selection jumping on the one-second refresh.

export interface Keyed {
  id: string;
  /** Changes whenever the rendered content would. */
  signature: string;
}

export interface RenderPlan {
  unchanged: boolean;
  /** In display order; `reuse` keeps the existing node for that id. */
  items: Array<{ id: string; reuse: boolean }>;
  removed: string[];
}

export function planRender(previous: readonly Keyed[], next: readonly Keyed[]): RenderPlan {
  const before = new Map(previous.map((item) => [item.id, item.signature]));
  const items = next.map((item) => ({ id: item.id, reuse: before.get(item.id) === item.signature }));
  const kept = new Set(next.map((item) => item.id));
  const removed = previous.filter((item) => !kept.has(item.id)).map((item) => item.id);
  const unchanged = previous.length === next.length && next.every((item, index) => previous[index].id === item.id && items[index].reuse);
  return { unchanged, items, removed };
}
