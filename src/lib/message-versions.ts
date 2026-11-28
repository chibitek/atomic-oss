import type { Bot, Message } from "@/state/store";

const groupsByTranscript = new WeakMap<readonly Message[], ReadonlyMap<string | null, Message[]>>();

function versionGroups(messages: readonly Message[]): ReadonlyMap<string | null, Message[]> {
  const cached = groupsByTranscript.get(messages);
  if (cached) return cached;

  const groups = new Map<string | null, Message[]>();
  for (const message of messages) {
    if (message.role !== "user" || message.kind !== "text") continue;
    const parentId = message.parentId ?? null;
    const group = groups.get(parentId);
    if (group) group.push(message);
    else groups.set(parentId, [message]);
  }
  for (const group of groups.values()) group.sort((a, b) => a.at - b.at);
  groupsByTranscript.set(messages, groups);
  return groups;
}

/** All versions of a user message, oldest first. Transcript state is
 * immutable, so its identity can key the shared per-render-group cache. */
export function messageVersions(bot: Pick<Bot, "messages">, message: Message): Message[] {
  if (message.role !== "user" || message.kind !== "text") return [message];
  return versionGroups(bot.messages).get(message.parentId ?? null) ?? [message];
}
