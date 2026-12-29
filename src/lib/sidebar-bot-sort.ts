// Sorting the sidebar's bots (and the group chats listed beside them).
// Erick asked for Grok Bot-style ordering with at least Recent and
// Alphabetical. "Manual" keeps each list's existing order: the Teams tree's
// stored order and pin order, and the Chats list's newest-first order. So
// Manual is the default and nothing moves until someone picks a sort.
// Pure, so the comparators are testable without a store.

export type SidebarBotSort = "manual" | "recent" | "alphabetical";

export const SIDEBAR_BOT_SORTS: readonly SidebarBotSort[] = ["manual", "recent", "alphabetical"];
export const SIDEBAR_BOT_SORT_KEY = "openmausbot.sidebarBotSort.v1";

export function parseSidebarBotSort(value: string | null | undefined): SidebarBotSort {
  return value === "recent" || value === "alphabetical" ? value : "manual";
}

export function loadSidebarBotSort(storage?: Pick<Storage, "getItem"> | null): SidebarBotSort {
  try {
    const target = storage === undefined ? (globalThis.localStorage ?? null) : storage;
    return parseSidebarBotSort(target?.getItem(SIDEBAR_BOT_SORT_KEY) ?? null);
  } catch {
    return "manual";
  }
}

// One in-memory value shared by the sort menu and both sidebar views, so a
// pick re-renders the lists at once; localStorage carries it across restarts.
let currentSort: SidebarBotSort | null = null;
const listeners = new Set<() => void>();

export function sidebarBotSortSnapshot(): SidebarBotSort {
  if (currentSort === null) currentSort = loadSidebarBotSort();
  return currentSort;
}

export function subscribeSidebarBotSort(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setSidebarBotSort(sort: SidebarBotSort): void {
  currentSort = sort;
  saveSidebarBotSort(sort);
  for (const listener of listeners) listener();
}

export function saveSidebarBotSort(sort: SidebarBotSort, storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const target = storage === undefined ? (globalThis.localStorage ?? null) : storage;
    target?.setItem(SIDEBAR_BOT_SORT_KEY, sort);
  } catch {
    // Private browsing and locked-down webviews may reject localStorage.
    // The in-memory React state still makes the control useful this session.
  }
}

type RecencyTask = {
  threadId: string;
  createdAt?: number;
  updatedAt?: number;
  routineRunId?: string;
  archivedAt?: number;
  closedBy?: unknown;
};

/** Newest message, else creation; the rule recent-conversations.ts uses. */

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A bot's last activity: the newest stamp across its threads, routine runs
 * left out. Archived and closed threads still count, because the bot was
 * used then. A bot with no thread stamps falls back to its own createdAt. */
export function botRecency(bot: { threadId?: string; createdAt?: number; tasks?: readonly RecencyTask[] }): number {
  const tasks = (bot.tasks ?? []).filter((task) => !task.routineRunId);
  let best: number | null = null;
  for (const task of tasks) {
    const stamp = finite(task.updatedAt) ?? finite(task.createdAt);
    if (stamp !== null && (best === null || stamp > best)) best = stamp;
  }
  return best ?? finite(bot.createdAt) ?? 0;
}

/** A group chat's last activity, the same way. */
export function groupRecency(group: { createdAt?: number; tasks?: readonly RecencyTask[] }): number {
  let best: number | null = null;
  for (const task of group.tasks ?? []) {
    const stamp = finite(task.updatedAt) ?? finite(task.createdAt);
    if (stamp !== null && (best === null || stamp > best)) best = stamp;
  }
  return best ?? finite(group.createdAt) ?? 0;
}

/** A-Z, ignoring case and accents; numeric so "Bot 2" comes before "Bot 10". */
export function compareSidebarNames(a: string | undefined, b: string | undefined): number {
  return (a ?? "").trim().localeCompare((b ?? "").trim(), undefined, { sensitivity: "base", numeric: true });
}

export type SortAccessors<T> = {
  name: (item: T) => string | undefined;
  recency: (item: T) => number;
  /** Items that never move (Chibi, a team's Chief of Staff) keep their slots. */
  fixed?: (item: T) => boolean;
};

/** `items` in the chosen order. Manual returns the input order untouched.
 * Recent is newest first; ties and missing stamps fall back to A-Z, then to
 * the input order. Alphabetical is A-Z; equal names keep the input order. */
export function sortSidebarItems<T>(items: readonly T[], sort: SidebarBotSort, by: SortAccessors<T>): T[] {
  if (sort === "manual") return [...items];
  const movable = items.map((item, index) => ({ item, index })).filter(({ item }) => !by.fixed?.(item));
  movable.sort((a, b) => {
    if (sort === "recent") {
      const diff = (finite(by.recency(b.item)) ?? 0) - (finite(by.recency(a.item)) ?? 0);
      if (diff !== 0) return diff;
    }
    return compareSidebarNames(by.name(a.item), by.name(b.item)) || a.index - b.index;
  });
  if (!by.fixed) return movable.map(({ item }) => item);
  // Fixed items stay where they were; the sorted ones fill the other slots.
  let next = 0;
  return items.map((item) => (by.fixed!(item) ? item : movable[next++]!.item));
}

export function sortSidebarBots<T extends { name?: string; threadId?: string; createdAt?: number; tasks?: readonly RecencyTask[]; builtin?: string; chiefOfStaff?: boolean }>(
  bots: readonly T[],
  sort: SidebarBotSort,
  options: { keepChiefs?: boolean } = {},
): T[] {
  return sortSidebarItems(bots, sort, {
    name: (bot) => bot.name,
    recency: botRecency,
    fixed: (bot) => bot.builtin === "chibi" || (Boolean(options.keepChiefs) && Boolean(bot.chiefOfStaff)),
  });
}

export function sortSidebarGroups<T extends { name?: string; createdAt?: number; tasks?: readonly RecencyTask[] }>(
  groups: readonly T[],
  sort: SidebarBotSort,
): T[] {
  return sortSidebarItems(groups, sort, { name: (group) => group.name, recency: groupRecency });
}

/** Pinned tiles: Chibi stays first; the rest follow the chosen sort. */
export function sortPinnedEntries<E extends { kind: "bot" | "room"; bot?: { name?: string; builtin?: string; createdAt?: number; tasks?: readonly RecencyTask[] }; group?: { name?: string; createdAt?: number; tasks?: readonly RecencyTask[] } }>(
  entries: readonly E[],
  sort: SidebarBotSort,
): E[] {
  const sorted = sortSidebarItems(entries, sort, {
    name: (entry) => (entry.kind === "bot" ? entry.bot?.name : entry.group?.name),
    recency: (entry) => (entry.kind === "bot" ? (entry.bot ? botRecency(entry.bot) : 0) : entry.group ? groupRecency(entry.group) : 0),
  });
  if (sort === "manual") return sorted;
  // Chibi, the built-in orchestrator, always leads the grid.
  const chibi = sorted.findIndex((entry) => entry.kind === "bot" && entry.bot?.builtin === "chibi");
  if (chibi > 0) sorted.unshift(...sorted.splice(chibi, 1));
  return sorted;
}
