// What a room turn on this install is given (docs/chibitek/team-room-plan.md
// 5.2, 5.3): the company mix that decides sharing, the messages a bot may read,
// and who it is answering. The rules themselves are in shared/team-rooms.ts.
import {
  CHANNEL_SHARE_CATEGORIES, ROOM_SHARE_CATEGORIES, STAFF_REALM, isChannel, isCrossCompany, isStaffOnly, roomSharePolicy,
  type SharePolicy,
} from "../../shared/team-rooms.ts";
import { GROUP_TAGS, addressedBots, taggedInRoom } from "../../shared/room-conversation.ts";
import { RoomsApiError } from "./backend.ts";
import { messageWithFileNames } from "./files.ts";
import { roomPeople, roomTurnText, type RoomTurnRestriction } from "./turn.ts";
import type { BotRow, MemberRow, MessageRow, RoomRow, RoomTurnOutcome, TeamRoomDetail, TeamRoomsDeps, TeamRoomsNotification, TurnRow } from "./types.ts";
import { personalGoalRun } from "../personal-goal-turn.ts";

interface RoomContents { room: RoomRow; members: MemberRow[]; bots: BotRow[]; messages: MessageRow[] }

/** The backend's answer to turns/claim. staff_channel is missing from a
 * backend that does not know staff Channels yet. */
export interface TurnClaim { claimed: boolean; requested_by_name?: string | null; cross_company?: boolean; staff_channel?: boolean }

/** Who is in the room, as the sharing rules see it. */
export const companyMix = ({ members }: Pick<RoomContents, "members">) => ({
  crossCompany: isCrossCompany(members.map((m) => ({ realm: m.realm, realmName: m.realm_name }))),
  staffOnly: isStaffOnly(members),
});

/** The bot and conversation behind a room bot that runs on this computer. */
export function localBinding(deps: Pick<TeamRoomsDeps, "installId" | "localBots" | "roomThread" | "goals">, room: RoomRow, bot: BotRow, me: string): Pick<TeamRoomDetail["bots"][number], "localBotId" | "localThreadId" | "goalRun"> {
  const here = bot.owner_user_id === me && bot.host_install_id === deps.installId && deps.localBots().some((b) => b.id === bot.local_bot_id);
  if (!here) return { localBotId: null, localThreadId: null };
  const localThreadId = room.archived_at ? null : deps.roomThread?.(room.id, bot.local_bot_id, room.title) ?? null;
  const goal = localThreadId ? deps.goals?.get(localThreadId) : undefined;
  return { localBotId: bot.local_bot_id, localThreadId, ...(goal ? { goalRun: personalGoalRun(goal, bot.display_name) } : {}) };
}

/** The stored policy after an owner changes what their bot shares. */
export function changedShare(state: RoomContents, bot: BotRow, share: Partial<SharePolicy> | undefined): { share_policy?: SharePolicy } {
  const channel = isChannel(state.room.source);
  const company = companyMix(state);
  if (channel && !company.staffOnly) {
    if (!share) return {};
    throw new RoomsApiError(403, "bad_request", "Chibis share only in Channels where everyone is Chibitek staff.");
  }
  if (channel && share?.files === true) throw new RoomsApiError(403, "bad_request", "Files on your computer are never shared in Channels.");
  const next = roomSharePolicy(state.room.source, bot.share_policy, company);
  for (const key of channel ? CHANNEL_SHARE_CATEGORIES : ROOM_SHARE_CATEGORIES) if (typeof share?.[key] === "boolean") next[key] = share[key]!;
  return { share_policy: next };
}

/** The messages a bot may be given. In a Channel people from other companies
 * have joined, only what was said since the first of them came in: earlier
 * lines can hold what staff Chibis shared among staff. */
function turnHistory(state: RoomContents, trigger: MessageRow): MessageRow[] {
  const outsiders = isChannel(state.room.source) ? state.members.filter((m) => m.realm !== STAFF_REALM).map((m) => Date.parse(m.joined_at)) : [];
  const since = outsiders.length ? Math.min(...outsiders) : 0;
  return state.messages.filter((m) => m.seq < trigger.seq && !m.deleted_at && Date.parse(m.created_at) >= since);
}

/** What this computer handles in a room that an older one does not: the phone
 * offers these only when it is told. */
export const PHONE_FEATURES = { sendsFiles: true, groupTags: GROUP_TAGS } as const;

/** Everyone who can be tagged here. */
const taggable = (state: RoomContents) => ({
  bots: state.bots.map((b) => ({ id: b.id, displayName: b.display_name })),
  people: state.members.map((m) => ({ userId: m.user_id, name: m.display_name })),
});

/** The Chibis a person's message here is for, tagged or not. */
export function addressees(state: RoomContents, body: string, authorUserId: string, now: number): string[] {
  return addressedBots({
    body, authorUserId, now, ...taggable(state),
    messages: state.messages.map((m) => ({ kind: m.author_kind, authorUserId: m.author_user_id, botId: m.author_bot_id, body: m.body, mentions: m.mentions, at: m.created_at, deleted: Boolean(m.deleted_at) })),
  });
}

/** What the room reads when a turn is over. */
export function turnAnswer(bot: BotRow, outcome: RoomTurnOutcome): string {
  return outcome.ok
    ? outcome.reply.trim() || `${bot.display_name} had nothing to add.`
    : `${bot.display_name} could not answer: ${outcome.error ?? "the turn did not finish"}`;
}

/** What one claimed turn may use, and its text. */
export function roomTurn(state: RoomContents, turn: TurnRow, bot: BotRow, trigger: MessageRow, claim: TurnClaim, workDir: string): { restriction: RoomTurnRestriction; text: string; visible: MessageRow[] } {
  const crossCompany = claim.cross_company ?? companyMix(state).crossCompany;
  // Only the backend's word at claim time opens staff sharing: it is also what
  // holds the answer back if someone else joins before it is posted.
  const staffOnly = false;
  const byChibi = trigger.author_kind === "bot";
  const requestedByName = claim.requested_by_name ?? trigger.author_name;
  const restriction: RoomTurnRestriction = {
    roomId: state.room.id,
    roomTitle: state.room.title,
    turnId: turn.id,
    botDisplayName: bot.display_name,
    share: roomSharePolicy(state.room.source, bot.share_policy, { crossCompany, staffOnly }),
    crossCompany,
    staffChannel: isChannel(state.room.source) && staffOnly,
    depth: turn.depth ?? 0,
    ...(byChibi ? { askedByChibi: trigger.author_name } : {}),
    otherChibis: state.bots.filter((b) => b.id !== bot.id).map((b) => b.display_name),
    alsoAsked: state.bots.filter((b) => b.id !== bot.id && trigger.mentions.includes(b.id)).map((b) => b.display_name),
    requestedByOwner: turn.requested_by === bot.owner_user_id && !byChibi,
    requestedByName,
    workDir,
    people: roomPeople(state.members),
  };
  const history = turnHistory(state, trigger);
  const lines = history.map((m) => ({ author: m.author_name || "Someone", body: messageWithFileNames(m), kind: m.author_kind }));
  const from = byChibi ? `${trigger.author_name} (working on a request from ${requestedByName})` : requestedByName;
  return { restriction, text: roomTurnText(lines, { from, body: messageWithFileNames(trigger) }), visible: [...history, trigger] };
}

/** What to tell the person on this computer about a new message, if anything. */
export function messageNotification(state: RoomContents, message: MessageRow, me: string | undefined): TeamRoomsNotification | null {
  if (!me || message.author_user_id === me && message.author_kind === "human") return null;
  const mine = state.members.find((m) => m.user_id === me);
  if (!mine || mine.notify === "none") return null;
  const tell = (body: string): TeamRoomsNotification => ({ roomId: state.room.id, title: state.room.title, body });
  if (message.author_kind === "bot" && message.turn_id) {
    const trigger = state.messages.find((m) => m.id === message.reply_to);
    return trigger?.author_user_id === me ? tell(`${message.author_name}: ${message.body}`) : null;
  }
  if (message.author_kind === "system") {
    const joined = mine.role === "owner" && / joined/.test(message.body);
    const reset = /other companies\. Every bot's sharing/.test(message.body) && state.bots.some((b) => b.owner_user_id === me);
    return joined || reset ? tell(message.body) : null;
  }
  const mentionsMe = taggedInRoom(message.body, taggable(state)).people.includes(me);
  return mine.notify === "all" || mentionsMe ? tell(`${message.author_name}: ${message.body}`) : null;
}
