// Who an untagged message in a Channel or Team Room is for. Tagging starts a
// conversation with a Chibi; after that, people answer it the way they would
// answer a person, without tagging it again. The Atomic that posts the message
// decides, and stores the answer as the message's mentions, so the backend
// still starts one turn per mention and nothing else.
import { mentionedBots, type AuthorKind, type MentionableBot } from "./team-rooms.ts";

/** After this long without a word, a Chibi has to be tagged again. */
export const CONVERSATION_IDLE_MS = 60 * 60_000;

export interface ConversationMessage {
  kind: AuthorKind;
  authorUserId: string | null;
  botId: string | null;
  body: string;
  mentions: readonly string[];
  at: string;
  deleted?: boolean;
}

export interface MentionablePerson { userId: string; name: string }

/** Tags that reach a whole group. A bot or person of that name comes first. */
export const GROUP_TAGS = ["everyone", "bots", "people"] as const;
export type GroupTag = (typeof GROUP_TAGS)[number];

/** The bots and people tagged in `body`: a bot by its name, a person by full
 * or first name, or a whole group at once. */
export function taggedInRoom(body: string, room: { bots: readonly MentionableBot[]; people: readonly MentionablePerson[] }): { bots: string[]; people: string[] } {
  const reach = new Map<string, { bots: string[]; people: string[] }>();
  const key = (name: string) => name.trim().toLocaleLowerCase();
  for (const bot of room.bots) if (key(bot.displayName) && !reach.has(key(bot.displayName))) reach.set(key(bot.displayName), { bots: [bot.id], people: [] });
  for (const { userId, name } of room.people) {
    const full = key(name);
    for (const known of new Set([full, full.split(/\s+/)[0] ?? ""])) {
      if (!known) continue;
      const same = reach.get(known);
      if (!same) reach.set(known, { bots: [], people: [userId] });
      else if (!same.bots.length) same.people.push(userId);
    }
  }
  const bots = room.bots.map((bot) => bot.id);
  const people = room.people.map((person) => person.userId);
  const groups: Record<GroupTag, { bots: string[]; people: string[] }> = { everyone: { bots, people }, bots: { bots, people: [] }, people: { bots: [], people } };
  for (const tag of GROUP_TAGS) if (!reach.has(tag)) reach.set(tag, groups[tag]);
  const found = mentionedBots(body, [...reach.keys()].map((name) => ({ id: name, displayName: name }))).map((name) => reach.get(name)!);
  return { bots: [...new Set(found.flatMap((one) => one.bots))], people: [...new Set(found.flatMap((one) => one.people))] };
}

/** The Chibis an untagged message from `authorUserId` continues with: the one
 * that spoke last, or those the author asked and is still waiting for. None
 * once another person has the floor. `messages` are oldest first. */
export function conversationBots(messages: readonly ConversationMessage[], authorUserId: string, room: { bots: readonly MentionableBot[]; people: readonly MentionablePerson[] }, now: number): string[] {
  let spokeLast: string | null = null;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    if (message.deleted || message.kind === "system") continue;
    if (now - Date.parse(message.at) > CONVERSATION_IDLE_MS) break;
    if (message.kind === "bot") {
      spokeLast ??= message.botId;
      continue;
    }
    if (message.authorUserId !== authorUserId) break;
    // Several Chibis were asked together: they all stay in the conversation.
    if (message.mentions.length) return [...message.mentions];
    if (taggedInRoom(message.body, room).people.length) break;
  }
  return spokeLast ? [spokeLast] : [];
}

/** The Chibis a person's message is for: the ones it tags; none when it tags
 * only people; otherwise the ones it continues with. */
export function addressedBots(input: { body: string; authorUserId: string; bots: readonly MentionableBot[]; people: readonly MentionablePerson[]; messages: readonly ConversationMessage[]; now: number }): string[] {
  const tagged = taggedInRoom(input.body, input);
  if (tagged.bots.length) return tagged.bots;
  if (tagged.people.length) return [];
  const here = new Set(input.bots.map((bot) => bot.id));
  return conversationBots(input.messages, input.authorUserId, input, input.now).filter((id) => here.has(id));
}
