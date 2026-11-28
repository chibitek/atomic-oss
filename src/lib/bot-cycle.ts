/** The bot the previous/next shortcut lands on. With no bot selected (a room,
 * or a hidden bot) "next" starts at the first bot and "previous" at the last. */
export function adjacentBot<T>(bots: readonly T[], selectedIndex: number, direction: 1 | -1): T | undefined {
  if (!bots.length) return undefined;
  if (selectedIndex < 0) return direction === 1 ? bots[0] : bots[bots.length - 1];
  return bots[(selectedIndex + direction + bots.length) % bots.length];
}
