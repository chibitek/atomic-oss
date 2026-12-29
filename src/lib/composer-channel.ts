// What the shared message box needs to know about a Channel or Team Room:
// who can be tagged, and how a message is delivered. Everything else about
// writing a message (dictation, drafts, tags, retry) is the box's own.
import type { MentionChoice } from "@/components/ComposerPickers";
import type { Bot } from "@/state/store";
import type { GoalRun } from "./composer-goal";
import { GROUP_TAGS } from "../../shared/room-conversation";
import { t } from "./i18n";

export interface ComposerChannel {
  id: string;
  name: string;
  placeholder: string;
  people: readonly { userId: string; name: string; isMe: boolean }[];
  bots: readonly { id: string; displayName: string; available: boolean }[];
  /** The person's own Chibi here, as its conversation for this room has it:
   * what its approval level is set on. It applies to their own requests. */
  mine?: Bot;
  /** The Goal it is working on here, if any. */
  goalRun?: GoalRun;
  /** Deliver a message once per `sendId`; `failed` puts the draft back. */
  send(body: string, sendId: string, failed: () => void): void;
  /** The text as it is typed. */
  onText?(text: string): void;
}

export const channelDraftId = (roomId: string) => `room:${roomId}`;

/** Everyone in the room but the person typing: Chibis, people, then the tags
 * that reach all of them at once. */
export function channelMentionChoices({ bots, people }: Pick<ComposerChannel, "bots" | "people">): MentionChoice[] {
  const others = people.filter((person) => !person.isMe);
  const reached = { everyone: bots.length + others.length, bots: bots.length, people: others.length };
  return [
    ...bots.map((bot) => ({ id: bot.id, name: bot.displayName, member: { is: "chibi" as const, label: bot.available ? t("composer.mention.agent") : t("teamRooms.bot.away") } })),
    ...others.map((person) => ({ id: person.userId, name: person.name, member: { is: "person" as const, label: t("composer.mention.person") } })),
    ...GROUP_TAGS.filter((tag) => reached[tag]).map((tag) => ({ id: `__${tag}__`, name: tag, member: { is: "group" as const, label: t(`composer.mention.all.${tag}`) } })),
  ];
}
