/** Follows the newest child from `from` down to a leaf, in one pass over the
 * thread. The later stored sibling wins a timestamp tie. */
export function newestLeaf(messages: ReadonlyArray<{ id: string; parentId?: string | null; at: number }>, from: string): string {
  const newestChild = new Map<string, { id: string; at: number }>();
  for (const message of messages) {
    if (typeof message.parentId !== "string") continue;
    const previous = newestChild.get(message.parentId);
    if (!previous || message.at >= previous.at) newestChild.set(message.parentId, message);
  }
  let leaf = from;
  for (let child = newestChild.get(leaf); child; child = newestChild.get(leaf)) leaf = child.id;
  return leaf;
}
