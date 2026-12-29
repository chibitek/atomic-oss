import type { SharePolicy } from "../../shared/team-rooms.ts";
import type { GroupTag } from "../../shared/room-conversation.ts";
import type { RoomsBackend } from "./backend.ts";
import type { PersonalGoalRun } from "../personal-goal-turn.ts";
import type { RoomGoalRuntime, RoomGoalStart } from "./goals.ts";
import type { RoomTurnRestriction } from "./turn.ts";

// ── Rows as the backend returns them ────────────────────────────────────

/** A file a message carries; its bytes are in the room's storage. */
export interface RoomFile { id: string; name: string; mime: string; size: number }

export interface RoomRow { id: string; title: string; created_by: string; home_realm: string; home_realm_name: string | null; include_history: boolean; source: Record<string, string> | null; created_at: string; archived_at: string | null }
export interface MemberRow { room_id: string; user_id: string; display_name: string; realm: string | null; realm_name: string | null; role: "owner" | "member"; joined_at: string; removed_at: string | null; last_read_seq: number; notify: "all" | "mentions" | "none" }
export interface BotRow { id: string; room_id: string; owner_user_id: string; host_install_id: string; local_bot_id: string; bot_name: string; display_name: string; hipaa: boolean; share_policy: unknown; daily_turn_cap: number; removed_at: string | null }
export interface MessageRow { id: string; room_id: string; seq: number; author_kind: "human" | "bot" | "system"; author_user_id: string | null; author_bot_id: string | null; author_name: string; turn_id: string | null; body: string; mentions: string[]; reply_to: string | null; imported: boolean; created_at: string; edited_at: string | null; deleted_at: string | null; client_msg_id?: string; attachments?: RoomFile[] }
export interface TurnRow { id: string; room_id: string; bot_id: string; trigger_message_id: string; requested_by: string; status: string; claimed_by_install: string | null; depth?: number; created_at: string }
export interface ApprovalRow { id: string; room_id: string; turn_id: string; bot_id: string; approver_user_id: string; requested_by: string; summary: string; status: string; created_at: string }
export interface InviteRow { id: string; room_id: string; expires_at: string; max_uses: number | null; uses: number; revoked_at: string | null; created_at: string }
export interface PresenceRow { user_id: string; install_id: string; hosted_bot_ids: string[]; last_seen: string }

// ── What this install knows about its own bots ──────────────────────────

export interface LocalBot {
  /** Determined from Atomic's built-in identity, never the display name. */
  primary?: boolean;
  id: string;
  name: string;
  /** The Private Bot (shared/personal-bot.ts isPersonalBot). */
  private: boolean;
  hipaa: boolean;
}

export interface RoomTurnRun {
  localBotId: string;
  restriction: RoomTurnRestriction;
  text: string;
  /** The owner set a Goal: the request stays open while its turns run. */
  goal?: RoomGoalStart;
}

export interface RoomTurnOutcome {
  ok: boolean;
  reply: string;
  usage?: Record<string, unknown>;
  error?: string;
}

export interface TeamRoomsNotification {
  roomId: string;
  title: string;
  body: string;
}

export interface TeamRoomsDeps {
  dataDir: string;
  channelProof?: (botId: string) => Promise<Record<string, unknown>>;
  backend: RoomsBackend;
  installId: string;
  device: "mac" | "windows" | "linux";
  localBots: () => LocalBot[];
  /** Run one room turn on this install, on the bot owner's own engines. */
  runTurn: (run: RoomTurnRun) => Promise<RoomTurnOutcome>;
  /** The local conversation one of this person's bots uses for a room, made
   * on first use. Its approval level is the one the bot answers them with. */
  roomThread?: (roomId: string, localBotId: string, title: string) => string | null;
  /** This computer's Goals, for the ones set in a room. */
  goals?: RoomGoalRuntime;
  /** Copy text to the person's own Nexus (work scope). */
  saveToNexus?: (input: { roomTitle: string; text: string; link: string }) => Promise<void>;
  notify: (notification: TeamRoomsNotification) => void;
  /** Something changed; the renderer refetches. */
  changed: (roomId: string | null) => void;
  /** The person left or lost a room: delete what this install kept of it
   * outside the cache (the bots' local Team Room conversations). */
  forgotRoom?: (roomId: string) => void;
  realtime?: boolean;
  /** How often to resume by seq even with Realtime up (default 20 s). */
  pollMs?: number;
  now?: () => number;
}

// ── What the renderer sees ──────────────────────────────────────────────

export interface TeamRoomSummary {
  kind: "channel" | "room";
  id: string;
  title: string;
  isOwner: boolean;
  crossCompany: boolean;
  companies: string[];
  unread: number;
  archived: boolean;
  lastMessageAt: string | null;
}

export interface TeamRoomDetail extends TeamRoomSummary {
  /** A Channel where everyone is Chibitek staff: Chibis share and may ask
   * each other. */
  staffChannel: boolean;
  /** This computer sends files here. The phone attaches only when it says so:
   * an older computer would post the file's path as text. */
  sendsFiles: true;
  /** The group tags this computer understands, for the phone to offer. */
  groupTags: readonly GroupTag[];
  me: string;
  members: { userId: string; name: string; company: string; role: "owner" | "member"; isMe: boolean }[];
  bots: { id: string; displayName: string; botName: string; ownerUserId: string; ownerName: string; isMine: boolean; localBotId: string | null; localThreadId: string | null; goalRun?: PersonalGoalRun; available: boolean; share: SharePolicy; dailyTurnCap: number }[];
  messages: { id: string; seq: number; kind: "human" | "bot" | "system"; author: string; authorUserId: string | null; botId: string | null; body: string; at: string; mentions: string[]; imported: boolean; mine: boolean; turnStatus?: string; files?: RoomFile[] }[];
  approvals: { id: string; botId: string; summary: string; approverName: string; isMine: boolean }[];
  pendingTurns: { id: string; botId: string; status: string }[];
}

export type TeamRoomsStatus =
  | { state: "signed_out" }
  | { state: "error"; code: string; message: string }
  | { state: "ready"; userId: string; name: string; company: string | null };

