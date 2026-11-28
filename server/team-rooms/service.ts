// Team Rooms on this install (docs/chibitek/team-room-plan.md): keeps the
// rooms the signed-in person is in, runs the turns of the bots this install
// hosts, mirrors their approvals into the room, and keeps a local display
// cache that is deleted when the person leaves a room.
//
// Identity is the Stiki sign-in (server/stiki-session.ts). Signed out, the
// service holds nothing and does nothing.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  PRESENCE_HEARTBEAT_MS, ROOM_MESSAGE_MAX, ROOM_TITLE_MAX, botAvailable, canAddBot, companyNames, inviteTokenFrom,
  isChannel, isCrossCompany, mentionedBots, roomSharePolicy, SHARE_CATEGORIES,
  type InviteExpiryDays, type InviteMaxUses, type SharePolicy,
} from "../../shared/team-rooms.ts";
import { RoomsApiError, type RoomsSession } from "./backend.ts";
import { RoomsRealtime, type RealtimeChange } from "./realtime.ts";
import { roomTurnText, type RoomTurnRestriction } from "./turn.ts";

import type { RoomRow, MemberRow, BotRow, MessageRow, TurnRow, ApprovalRow, InviteRow, PresenceRow, RoomTurnOutcome, TeamRoomsDeps, TeamRoomSummary, TeamRoomDetail, TeamRoomsStatus } from "./types.ts";
export type { RoomRow, MemberRow, BotRow, MessageRow, TurnRow, ApprovalRow, InviteRow, PresenceRow, LocalBot, RoomTurnRun, RoomTurnOutcome, TeamRoomsNotification, TeamRoomsDeps, TeamRoomSummary, TeamRoomDetail, TeamRoomsStatus } from "./types.ts";

interface RoomState {
  room: RoomRow;
  members: MemberRow[];
  bots: BotRow[];
  messages: MessageRow[];
  turns: Map<string, TurnRow>;
  approvals: Map<string, ApprovalRow>;
}

interface RunningTurn {
  turn: TurnRow;
  bot: BotRow;
  /** Local approval requestId -> rooms approval id. */
  approvals: Map<string, string>;
}

const MAX_MESSAGES = 500;
const POLL_MS = 20_000;

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

export class TeamRoomsService {
  private session: RoomsSession | null = null;
  private status: TeamRoomsStatus = { state: "signed_out" };
  private readonly rooms = new Map<string, RoomState>();
  private presence = new Map<string, number>();
  /** threadId -> the room turn running there. */
  private readonly running = new Map<string, RunningTurn>();
  private readonly inFlight = new Set<string>();
  private realtime: RoomsRealtime | null = null;
  private timers: ReturnType<typeof setInterval>[] = [];
  private syncing: Promise<void> | null = null;
  private started = false;
  private readonly now: () => number;

  private readonly deps: TeamRoomsDeps;

  constructor(deps: TeamRoomsDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────

  /** Connect as the signed-in person; a no-op when signed out. */
  async start(): Promise<TeamRoomsStatus> {
    this.started = true;
    try {
      this.session = await this.deps.backend.session();
    } catch (error) {
      this.session = null;
      this.status = error instanceof RoomsApiError && error.code === "not_signed_in"
        ? { state: "signed_out" }
        : { state: "error", code: error instanceof RoomsApiError ? error.code : "backend", message: errorText(error) };
      this.deps.changed(null);
      return this.status;
    }
    this.status = { state: "ready", userId: this.session.userId, name: this.session.name, company: this.session.realmName };
    this.loadCache();
    await this.sync();
    if (this.deps.realtime !== false && !this.realtime) {
      this.realtime = new RoomsRealtime({
        url: this.deps.backend.url,
        key: this.deps.backend.key,
        token: async () => (await this.deps.backend.session()).token,
        onChange: (change) => this.onRealtime(change),
        onStatus: (connected) => { if (connected) void this.sync(); },
      });
      this.realtime.start();
    }
    if (!this.timers.length) {
      const poll = setInterval(() => void this.sync(), this.deps.pollMs ?? POLL_MS);
      const beat = setInterval(() => void this.heartbeat(), PRESENCE_HEARTBEAT_MS);
      for (const timer of [poll, beat]) (timer as { unref?: () => void }).unref?.();
      this.timers.push(poll, beat);
    }
    void this.heartbeat();
    this.deps.changed(null);
    return this.status;
  }

  /** Sign-out or account switch: forget everything this person had here. */
  stop(): void {
    this.started = false;
    this.realtime?.stop();
    this.realtime = null;
    for (const timer of this.timers) clearInterval(timer);
    this.timers = [];
    this.session = null;
    this.rooms.clear();
    this.status = { state: "signed_out" };
    this.deps.backend.reset();
    this.deps.changed(null);
  }

  /** Sign-in changed: start over as whoever is signed in now. */
  async restart(): Promise<TeamRoomsStatus> {
    this.stop();
    return this.start();
  }

  currentStatus(): TeamRoomsStatus {
    return this.status;
  }

  private me(): string {
    if (!this.session) throw new RoomsApiError(401, "not_signed_in", "Sign in to Chibitek to use Team Rooms.");
    return this.session.userId;
  }

  // ── Sync ──────────────────────────────────────────────────────────────

  /** Pull everything RLS lets this person see; messages resume by seq. */
  async sync(): Promise<void> {
    if (!this.session) return;
    if (this.syncing) return this.syncing;
    this.syncing = this.pull().catch((error) => {
      if (error instanceof RoomsApiError && error.code === "not_signed_in") this.stop();
      else console.warn(`[team-rooms] sync: ${errorText(error)}`);
    }).finally(() => { this.syncing = null; });
    return this.syncing;
  }

  private async pull(): Promise<void> {
    this.me();
    const backend = this.deps.backend;
    const rooms = await backend.select<RoomRow>("rooms", "select=*&order=created_at.desc");
    const ids = rooms.map((room) => room.id);
    const known = new Set(ids);
    // Rooms we can no longer read (left or removed): drop their cache.
    for (const id of this.rooms.keys()) if (!known.has(id)) this.forget(id);
    if (!ids.length) {
      this.saveCache();
      this.deps.changed(null);
      return;
    }
    const inList = `in.(${ids.join(",")})`;
    const [members, bots, turns, approvals] = await Promise.all([
      backend.select<MemberRow>("room_members", `room_id=${inList}&removed_at=is.null&select=*&order=joined_at`),
      backend.select<BotRow>("room_bots", `room_id=${inList}&removed_at=is.null&select=*&order=added_at`),
      backend.select<TurnRow>("room_turns", `room_id=${inList}&status=in.(queued,claimed,running,waiting_approval)&select=*`),
      backend.select<ApprovalRow>("room_approvals", `room_id=${inList}&status=eq.pending&select=*`),
    ]);
    const presence = await backend.select<PresenceRow>("room_presence", "select=user_id,install_id,hosted_bot_ids,last_seen");
    this.presence = new Map();
    for (const row of presence) for (const botId of row.hosted_bot_ids) {
      this.presence.set(botId, Math.max(this.presence.get(botId) ?? 0, Date.parse(row.last_seen)));
    }
    for (const room of rooms) {
      const state = this.rooms.get(room.id) ?? { room, members: [], bots: [], messages: [], turns: new Map(), approvals: new Map() };
      state.room = room;
      state.members = members.filter((m) => m.room_id === room.id);
      state.bots = bots.filter((b) => b.room_id === room.id);
      state.turns = new Map(turns.filter((t) => t.room_id === room.id).map((t) => [t.id, t]));
      state.approvals = new Map(approvals.filter((a) => a.room_id === room.id).map((a) => [a.id, a]));
      this.rooms.set(room.id, state);
      await this.pullMessages(state);
    }
    this.saveCache();
    this.deps.changed(null);
    this.dispatchTurns();
  }

  private async pullMessages(state: RoomState): Promise<void> {
    for (;;) {
      const page = await this.deps.backend.select<MessageRow>("room_messages",
        `room_id=eq.${state.room.id}&seq=gt.${state.messages.at(-1)?.seq ?? 0}&order=seq.asc&limit=200&select=*`);
      for (const message of page) this.addMessage(state, message, false);
      if (page.length < 200) break;
    }
  }

  private addMessage(state: RoomState, message: MessageRow, live: boolean): void {
    const at = state.messages.findIndex((m) => m.id === message.id);
    if (at >= 0) {
      state.messages[at] = message;
      return;
    }
    state.messages.push(message);
    state.messages.sort((a, b) => a.seq - b.seq);
    if (state.messages.length > MAX_MESSAGES) state.messages.splice(0, state.messages.length - MAX_MESSAGES);
    if (live) this.maybeNotify(state, message);
  }

  private onRealtime(change: RealtimeChange): void {
    const record = change.record;
    if (!record) return;
    const roomId = (change.table === "rooms" ? record.id : record.room_id) as string | undefined;
    if (!roomId) return;
    const state = this.rooms.get(roomId);
    if (!state) {
      // A room we just joined or were added to: pull everything.
      void this.sync();
      return;
    }
    switch (change.table) {
      case "room_messages":
        if (change.type !== "DELETE") {
          const message = record as unknown as MessageRow;
          const last = state.messages.at(-1)?.seq ?? 0;
          // A gap means a missed message: resume by seq instead.
          if (change.type === "INSERT" && message.seq > last + 1) {
            void this.sync();
            return;
          }
          this.addMessage(state, message, change.type === "INSERT");
        }
        break;
      case "room_turns": {
        const turn = record as unknown as TurnRow;
        if (["queued", "claimed", "running", "waiting_approval"].includes(turn.status)) state.turns.set(turn.id, turn);
        else state.turns.delete(turn.id);
        if (turn.status === "queued") this.dispatchTurns();
        break;
      }
      case "room_approvals": {
        const approval = record as unknown as ApprovalRow;
        if (approval.status === "pending") state.approvals.set(approval.id, approval);
        else state.approvals.delete(approval.id);
        break;
      }
      default:
        // Membership, bots or the room itself changed: pull it all again
        // (it also handles being removed).
        void this.sync();
        return;
    }
    this.saveCacheSoon();
    this.deps.changed(roomId);
  }

  private maybeNotify(state: RoomState, message: MessageRow): void {
    const me = this.session?.userId;
    if (!me || message.author_user_id === me && message.author_kind === "human") return;
    const mine = state.members.find((m) => m.user_id === me);
    if (!mine || mine.notify === "none") return;
    const title = state.room.title;
    if (message.author_kind === "bot" && message.turn_id) {
      const trigger = state.messages.find((m) => m.id === message.reply_to);
      if (trigger?.author_user_id === me) this.deps.notify({ roomId: state.room.id, title, body: `${message.author_name}: ${message.body}` });
      return;
    }
    if (message.author_kind === "system") {
      if (mine.role === "owner" && / joined/.test(message.body)) this.deps.notify({ roomId: state.room.id, title, body: message.body });
      else if (/other companies\. Every bot's sharing/.test(message.body) && state.bots.some((b) => b.owner_user_id === me)) this.deps.notify({ roomId: state.room.id, title, body: message.body });
      return;
    }
    const name = mine.display_name.split(/\s+/)[0] ?? "";
    const mentionsMe = name && new RegExp(`@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(message.body);
    if (mine.notify === "all" || mentionsMe) this.deps.notify({ roomId: state.room.id, title, body: `${message.author_name}: ${message.body}` });
  }

  // ── Views ─────────────────────────────────────────────────────────────

  list(): TeamRoomSummary[] {
    return [...this.rooms.values()].map((state) => this.summary(state))
      .sort((a, b) => (b.lastMessageAt ?? "").localeCompare(a.lastMessageAt ?? ""));
  }

  private summary(state: RoomState): TeamRoomSummary {
    const me = this.session?.userId;
    const mine = state.members.find((m) => m.user_id === me);
    const realms = state.members.map((m) => ({ realm: m.realm, realmName: m.realm_name }));
    return {
      id: state.room.id,
      title: state.room.title,
      kind: isChannel(state.room.source) ? "channel" : "room",
      isOwner: mine?.role === "owner",
      crossCompany: isCrossCompany(realms),
      companies: companyNames(realms),
      unread: mine ? state.messages.filter((m) => m.seq > mine.last_read_seq && m.author_user_id !== me).length : 0,
      archived: Boolean(state.room.archived_at),
      lastMessageAt: state.messages.at(-1)?.created_at ?? state.room.created_at,
    };
  }

  detail(roomId: string): TeamRoomDetail | null {
    const state = this.rooms.get(roomId);
    if (!state || !this.session) return null;
    const me = this.session.userId;
    const crossCompany = isCrossCompany(state.members.map((m) => ({ realm: m.realm, realmName: m.realm_name })));
    const names = new Map(state.members.map((m) => [m.user_id, m.display_name]));
    const local = new Map(this.deps.localBots().map((bot) => [bot.id, bot]));
    const turnByMessage = new Map([...state.turns.values()].map((t) => [t.trigger_message_id, t.status]));
    const now = this.now();
    return {
      ...this.summary(state),
      me,
      members: state.members.map((m) => ({ userId: m.user_id, name: m.display_name, company: m.realm_name ?? "No company", role: m.role, isMe: m.user_id === me })),
      bots: state.bots.map((b) => ({
        id: b.id, displayName: b.display_name, botName: b.bot_name, ownerUserId: b.owner_user_id, ownerName: names.get(b.owner_user_id) ?? "",
        isMine: b.owner_user_id === me,
        localBotId: b.owner_user_id === me && b.host_install_id === this.deps.installId && local.has(b.local_bot_id) ? b.local_bot_id : null,
        available: botAvailable(this.presence.get(b.id) ?? null, now),
        share: roomSharePolicy(state.room.source, b.share_policy, crossCompany),
        dailyTurnCap: b.daily_turn_cap,
      })),
      messages: state.messages.filter((m) => !m.deleted_at).map((m) => ({
        id: m.id, seq: m.seq, kind: m.author_kind, author: m.author_name, authorUserId: m.author_user_id, botId: m.author_bot_id,
        body: m.body, at: m.created_at, mentions: m.mentions, imported: m.imported, mine: m.author_kind === "human" && m.author_user_id === me,
        ...(turnByMessage.has(m.id) ? { turnStatus: turnByMessage.get(m.id) } : {}),
      })),
      approvals: [...state.approvals.values()].map((a) => ({
        id: a.id, botId: a.bot_id, summary: a.summary, approverName: names.get(a.approver_user_id) ?? "", isMine: a.approver_user_id === me,
      })),
      pendingTurns: [...state.turns.values()].map((t) => ({ id: t.id, botId: t.bot_id, status: t.status })),
    };
  }

  // ── Actions ───────────────────────────────────────────────────────────

  async createRoom(input: { kind?: "channel" | "room"; title: string; share?: { localBotId: string; history: { kind: "human" | "bot"; body: string }[]; threadId: string } }): Promise<{ roomId: string }> {
    this.me();
    if (input.kind === "channel" && input.share) throw new RoomsApiError(400, "bad_request", "Channels start without private conversation history.");
    const title = input.title.trim().slice(0, ROOM_TITLE_MAX);
    if (!title) throw new RoomsApiError(400, "bad_request", "Give the room a name.");
    let bot: Record<string, unknown> | undefined;
    if (input.share) {
      const local = this.deps.localBots().find((b) => b.id === input.share!.localBotId);
      if (!local) throw new RoomsApiError(404, "not_found", "That bot is not on this computer.");
      // Atomic refuses the Private Bot before the backend does.
      if (local.private) throw new RoomsApiError(403, "private_bot", "Your Private Bot stays out of Team Rooms.");
      bot = { install_id: this.deps.installId, local_bot_id: local.id, bot_name: local.name, hipaa: local.hipaa, private: false };
    }
    if (input.kind === "channel") {
      const capability = await this.deps.backend.api<{ version: number }>("channels/capabilities");
      if (capability.version !== 1) throw new RoomsApiError(409, "bad_request", "This server does not support Channels yet.");
    }
    const result = await this.deps.backend.api<{ room: RoomRow }>("rooms/create", {
      title,
      ...(input.kind === "channel" ? { kind: "channel" } : {}),
      ...(input.share ? {
        source: { installId: this.deps.installId, botId: input.share.localBotId, threadId: input.share.threadId },
        bot,
        include_history: true,
        history: input.share.history.filter((m) => m.body.trim()).slice(-200).map((m) => ({ kind: m.kind, body: m.body.slice(0, ROOM_MESSAGE_MAX) })),
      } : {}),
    });
    await this.sync();
    return { roomId: result.room.id };
  }

  async renameRoom(roomId: string, title: string): Promise<void> {
    const clean = title.trim().slice(0, ROOM_TITLE_MAX);
    if (!clean) throw new RoomsApiError(400, "bad_request", "Give the room a name.");
    await this.deps.backend.update("rooms", `id=eq.${roomId}`, { title: clean });
    await this.sync();
  }

  async archiveRoom(roomId: string): Promise<void> {
    await this.deps.backend.api("rooms/archive", { room_id: roomId });
    await this.sync();
  }

  async invites(roomId: string): Promise<{ invites: InviteRow[]; joined: { inviteId: string; name: string; company: string }[] }> {
    const invites = await this.deps.backend.select<InviteRow>("room_invites", `room_id=eq.${roomId}&select=id,room_id,expires_at,max_uses,uses,revoked_at,created_at&order=created_at.desc`);
    const joined = await this.deps.backend.select<{ joined_via: string | null; display_name: string; realm_name: string | null }>("room_members",
      `room_id=eq.${roomId}&joined_via=not.is.null&select=joined_via,display_name,realm_name`);
    return { invites, joined: joined.map((m) => ({ inviteId: m.joined_via!, name: m.display_name, company: m.realm_name ?? "No company" })) };
  }

  async createInvite(roomId: string, options: { expiryDays?: InviteExpiryDays; maxUses?: InviteMaxUses }): Promise<{ link: string; invite: InviteRow }> {
    return this.deps.backend.api("invites/create", {
      room_id: roomId,
      ...(options.expiryDays !== undefined ? { expiry_days: options.expiryDays } : {}),
      ...(options.maxUses !== undefined ? { max_uses: options.maxUses } : {}),
    });
  }

  async revokeInvite(inviteId: string): Promise<void> {
    await this.deps.backend.api("invites/revoke", { invite_id: inviteId });
  }

  async preview(link: string): Promise<Record<string, unknown>> {
    const token = inviteTokenFrom(link);
    if (!token) throw new RoomsApiError(400, "invite_not_found", "This invite link is not valid.");
    return this.deps.backend.api("join/preview", { token });
  }

  async join(link: string): Promise<{ roomId: string; kind: "room" | "channel" }> {
    const token = inviteTokenFrom(link);
    if (!token) throw new RoomsApiError(400, "invite_not_found", "This invite link is not valid.");
    const result = await this.deps.backend.api<{ room: { id: string } }>("join", { token });
    await this.sync();
    return { roomId: result.room.id, kind: this.detail(result.room.id)?.kind ?? "room" };
  }

  async leave(roomId: string): Promise<void> {
    await this.deps.backend.api("leave", { room_id: roomId });
    this.forget(roomId);
    this.saveCache();
    this.deps.changed(null);
  }

  async removeMember(roomId: string, userId: string): Promise<void> {
    await this.deps.backend.api("members/remove", { room_id: roomId, user_id: userId });
    await this.sync();
  }

  /** "Add my bot": any bot this person made on this install, except the
   * Private Bot. */
  async addBot(roomId: string, localBotId: string): Promise<void> {
    const state = this.rooms.get(roomId);
    const local = this.deps.localBots().find((b) => b.id === localBotId);
    if (!state || !local) throw new RoomsApiError(404, "not_found", "That bot is not on this computer.");
    if (isChannel(state.room.source) && local.primary !== true) {
      throw new RoomsApiError(403, "bad_request", "Only your primary Chibi can join a channel.");
    }
    const decision = canAddBot(local, {
      crossCompany: isCrossCompany(state.members.map((m) => ({ realm: m.realm, realmName: m.realm_name }))),
      activeBots: state.bots.length,
      isMember: state.members.some((m) => m.user_id === this.me()),
    });
    if (!decision.ok) throw new RoomsApiError(403, decision.code, decision.reason);
    await this.deps.backend.api("bots/add", { ...await this.channelProof(roomId, local.id), room_id: roomId, install_id: this.deps.installId, local_bot_id: local.id, bot_name: local.name, hipaa: local.hipaa, private: false });
    await this.sync();
    void this.heartbeat();
  }

  async removeBot(botId: string): Promise<void> {
    await this.deps.backend.api("bots/remove", { bot_id: botId });
    await this.sync();
  }

  async setShare(botId: string, patch: { share?: Partial<SharePolicy>; dailyTurnCap?: number }): Promise<void> {
    const state = [...this.rooms.values()].find((s) => s.bots.some((b) => b.id === botId));
    const bot = state?.bots.find((b) => b.id === botId);
    if (!state || !bot || bot.owner_user_id !== this.me()) throw new RoomsApiError(403, "not_bot_owner", "Only the bot's owner changes what it may share.");
    const crossCompany = isCrossCompany(state.members.map((m) => ({ realm: m.realm, realmName: m.realm_name })));
    if (isChannel(state.room.source) && SHARE_CATEGORIES.some(key => patch.share?.[key] === true)) {
      throw new RoomsApiError(403, "bad_request", "Private capabilities stay with their owner in Channels.");
    }
    const next: SharePolicy = roomSharePolicy(state.room.source, bot.share_policy, crossCompany);
    for (const key of SHARE_CATEGORIES) if (typeof patch.share?.[key] === "boolean") next[key] = patch.share[key]!;
    const update: Record<string, unknown> = { share_policy: next };
    if (patch.dailyTurnCap !== undefined) update.daily_turn_cap = Math.max(0, Math.min(500, Math.round(patch.dailyTurnCap)));
    await this.deps.backend.update("room_bots", `id=eq.${botId}`, update);
    await this.sync();
  }

  /** A human message. Mentions are the room bots named with @. */
  async post(roomId: string, body: string, clientMsgId?: string): Promise<void> {
    const state = this.rooms.get(roomId);
    if (!state) throw new RoomsApiError(404, "not_found", "Room not found.");
    const text = body.trim();
    if (!text) return;
    if (text.length > ROOM_MESSAGE_MAX) throw new RoomsApiError(400, "bad_request", "That message is too long.");
    const mentions = mentionedBots(text, state.bots.map((b) => ({ id: b.id, displayName: b.display_name })));
    const row = await this.deps.backend.insert<MessageRow>("room_messages", {
      room_id: roomId, author_kind: "human", author_user_id: this.me(), body: text, mentions, client_msg_id: clientMsgId ?? randomUUID(),
    });
    this.addMessage(state, row, false);
    await this.markRead(roomId);
    this.deps.changed(roomId);
  }

  async markRead(roomId: string): Promise<void> {
    const state = this.rooms.get(roomId);
    const mine = state?.members.find((m) => m.user_id === this.session?.userId);
    const seq = state?.messages.at(-1)?.seq ?? 0;
    if (!state || !mine || mine.last_read_seq >= seq) return;
    mine.last_read_seq = seq;
    await this.deps.backend.update("room_members", `room_id=eq.${roomId}&user_id=eq.${mine.user_id}`, { last_read_seq: seq });
    this.deps.changed(roomId);
  }

  async setNotify(roomId: string, notify: "all" | "mentions" | "none"): Promise<void> {
    await this.deps.backend.update("room_members", `room_id=eq.${roomId}&user_id=eq.${this.me()}`, { notify });
    await this.sync();
  }

  /** "Save to my Nexus": a copy in the person's own Nexus, work scope. The
   * room itself never writes to anyone's Nexus. */
  async saveToNexus(roomId: string, messageId?: string): Promise<void> {
    const state = this.rooms.get(roomId);
    if (!state) throw new RoomsApiError(404, "not_found", "Room not found.");
    if (!this.deps.saveToNexus) throw new RoomsApiError(400, "bad_request", "Nexus is not connected on this computer.");
    const picked = messageId ? state.messages.filter((m) => m.id === messageId) : state.messages.filter((m) => !m.deleted_at);
    if (!picked.length) throw new RoomsApiError(404, "not_found", "Message not found.");
    const text = picked.map((m) => m.author_kind === "system" ? `(${m.body})` : `${m.author_name}: ${m.body}`).join("\n");
    await this.deps.saveToNexus({ roomTitle: state.room.title, text, link: `chibi://team-room/${roomId}${messageId ? `#${messageId}` : ""}` });
    await this.deps.backend.api("audit/saved-to-nexus", { room_id: roomId, ...(messageId ? { message_id: messageId } : {}) });
  }

  // ── Turns ─────────────────────────────────────────────────────────────

  /** Claim and run every queued turn for a bot this install hosts. */
  private dispatchTurns(): void {
    const me = this.session?.userId;
    if (!me) return;
    for (const state of this.rooms.values()) {
      for (const turn of state.turns.values()) {
        if (turn.status !== "queued" || this.inFlight.has(turn.id)) continue;
        const bot = state.bots.find((b) => b.id === turn.bot_id);
        if (!bot || bot.owner_user_id !== me || bot.host_install_id !== this.deps.installId) continue;
        this.inFlight.add(turn.id);
        void this.runTurn(state, turn, bot).finally(() => this.inFlight.delete(turn.id));
      }
    }
  }

  private async channelProof(roomId: string, botId: string): Promise<Record<string, unknown>> {
    const state = this.rooms.get(roomId);
    if (!state) throw new Error("Room is no longer available.");
    if (!isChannel(state.room.source)) return {};
    if (!this.deps.localBots().some((bot) => bot.id === botId && bot.primary && !bot.private)) throw new Error("Only your primary Chibi can answer in Channels.");
    if (!this.deps.channelProof) throw new Error("Chibi installation verification is unavailable.");
    return this.deps.channelProof(botId);
  }

  private async turnProof(turnId: string): Promise<Record<string, unknown>> {
    for (const state of this.rooms.values()) {
      const turn = state.turns.get(turnId);
      const bot = turn && state.bots.find((entry) => entry.id === turn.bot_id);
      if (bot) return this.channelProof(state.room.id, bot.local_bot_id);
    }
    throw new Error("Room turn is no longer available.");
  }

  private async finish(turnId: string, body: string, ok: boolean, usage?: Record<string, unknown>): Promise<void> {
    await this.deps.backend.api("turns/finish", { ...await this.turnProof(turnId), turn_id: turnId, install_id: this.deps.installId, body, status: ok ? "done" : "failed", ...(usage ? { usage } : {}) });
  }

  private async runTurn(state: RoomState, turn: TurnRow, bot: BotRow): Promise<void> {
    const local = this.deps.localBots().find((b) => b.id === bot.local_bot_id);
    let claim: { claimed: boolean; requested_by_name?: string | null; cross_company?: boolean };
    try {
      claim = await this.deps.backend.api("turns/claim", { ...await this.channelProof(state.room.id, bot.local_bot_id), turn_id: turn.id, install_id: this.deps.installId });
    } catch (error) {
      console.warn(`[team-rooms] claim ${turn.id}: ${errorText(error)}`);
      return;
    }
    if (!claim.claimed) return;
    // Refused twice: Atomic here, the backend at add time.
    if (!local || local.private || (isChannel(state.room.source) && local.primary !== true)) {
      await this.finish(turn.id, `${bot.display_name} is no longer available on its owner's computer.`, false).catch(() => {});
      return;
    }
    const crossCompany = claim.cross_company ?? isCrossCompany(state.members.map((m) => ({ realm: m.realm, realmName: m.realm_name })));
    const trigger = state.messages.find((m) => m.id === turn.trigger_message_id)
      ?? (await this.deps.backend.select<MessageRow>("room_messages", `id=eq.${turn.trigger_message_id}&select=*`))[0];
    if (!trigger) {
      await this.finish(turn.id, "", false).catch(() => {});
      return;
    }
    const requestedByName = claim.requested_by_name ?? trigger.author_name;
    const workDir = join(this.deps.dataDir, "team-rooms", "work", state.room.id);
    mkdirSync(workDir, { recursive: true });
    const restriction: RoomTurnRestriction = {
      roomId: state.room.id,
      roomTitle: state.room.title,
      turnId: turn.id,
      botDisplayName: bot.display_name,
      share: roomSharePolicy(state.room.source, bot.share_policy, crossCompany),
      crossCompany,
      requestedByOwner: turn.requested_by === bot.owner_user_id,
      requestedByName,
      workDir,
    };
    const lines = state.messages.filter((m) => m.seq < trigger.seq && !m.deleted_at)
      .map((m) => ({ author: m.author_name || "Someone", body: m.body, kind: m.author_kind }));
    const text = roomTurnText(lines, { from: requestedByName, body: trigger.body });
    try {
      await this.deps.backend.api("turns/status", { ...await this.channelProof(state.room.id, bot.local_bot_id), turn_id: turn.id, install_id: this.deps.installId, status: "running" });
    } catch {
      if (isChannel(state.room.source)) return;
    }
    let outcome: RoomTurnOutcome;
    try {
      outcome = await this.deps.runTurn({ localBotId: local.id, restriction, text });
    } catch (error) {
      outcome = { ok: false, reply: "", error: errorText(error) };
    }
    const body = outcome.ok
      ? (outcome.reply.trim() || `${bot.display_name} had nothing to add.`)
      : `${bot.display_name} could not answer: ${outcome.error ?? "the turn did not finish"}`;
    await this.finish(turn.id, body, outcome.ok, { ...outcome.usage, requested_by: turn.requested_by }).catch((error) => {
      console.warn(`[team-rooms] finish ${turn.id}: ${errorText(error)}`);
    });
  }

  /** The local thread a room turn runs in, so approvals can be mirrored. */
  bindTurnThread(threadId: string, restriction: RoomTurnRestriction): void {
    const state = this.rooms.get(restriction.roomId);
    const turn = state?.turns.get(restriction.turnId);
    const bot = turn && state?.bots.find((b) => b.id === turn.bot_id);
    if (!turn || !bot) return;
    this.running.set(threadId, { turn, bot, approvals: new Map() });
  }

  unbindTurnThread(threadId: string): void {
    this.running.delete(threadId);
  }

  /** The owner's approval card opened for a room turn: the room shows
   * "Waiting for <owner> to approve". */
  async approvalOpened(threadId: string, requestId: string, summary: string, actionHash: string): Promise<void> {
    const run = this.running.get(threadId);
    if (!run) return;
    try {
      const result = await this.deps.backend.api<{ approval_id: string }>("approvals/request", {
        ...await this.channelProof(run.turn.room_id, run.bot.local_bot_id), turn_id: run.turn.id, install_id: this.deps.installId, summary: summary.slice(0, 500) || "An action", action_hash: actionHash,
      });
      run.approvals.set(requestId, result.approval_id);
    } catch (error) {
      console.warn(`[team-rooms] approval request: ${errorText(error)}`);
    }
  }

  /** The owner decided the card (on the desktop or the paired iPhone). */
  async approvalResolved(threadId: string, requestId: string, approved: boolean, decidedOn: "desktop" | "iphone" = "desktop"): Promise<void> {
    const run = this.running.get(threadId);
    const approvalId = run?.approvals.get(requestId);
    if (!run || !approvalId) return;
    run.approvals.delete(requestId);
    try {
      await this.deps.backend.api("approvals/decide", { approval_id: approvalId, decision: approved ? "approved" : "denied", decided_on: decidedOn });
    } catch (error) {
      console.warn(`[team-rooms] approval decide: ${errorText(error)}`);
    }
  }

  isRoomTurnThread(threadId: string): boolean {
    return this.running.has(threadId);
  }

  // ── Presence ──────────────────────────────────────────────────────────

  private async heartbeat(): Promise<void> {
    if (!this.session) return;
    const me = this.session.userId;
    const hosted = [...this.rooms.values()].flatMap((s) => s.bots)
      .filter((b) => b.owner_user_id === me && b.host_install_id === this.deps.installId).map((b) => b.id);
    try {
      await this.deps.backend.upsert("room_presence", { user_id: me, install_id: this.deps.installId }, { device: this.deps.device, hosted_bot_ids: hosted, last_seen: new Date(this.now()).toISOString() });
    } catch (error) {
      if (!(error instanceof RoomsApiError && error.code === "offline")) console.warn(`[team-rooms] presence: ${errorText(error)}`);
    }
  }

  // ── Local cache (display only; deleted on leave) ──────────────────────

  private cacheDir(): string {
    return join(this.deps.dataDir, "team-rooms", "cache", this.session?.userId ?? "signed-out");
  }

  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private saveCacheSoon(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveCache();
    }, 2_000);
    (this.saveTimer as { unref?: () => void }).unref?.();
  }

  private saveCache(): void {
    if (!this.session) return;
    const dir = this.cacheDir();
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const state of this.rooms.values()) {
      writeFileSync(join(dir, `${state.room.id}.json`), JSON.stringify({ room: state.room, members: state.members, bots: state.bots, messages: state.messages }), { mode: 0o600 });
    }
  }

  private loadCache(): void {
    const dir = this.cacheDir();
    if (!existsSync(dir)) return;
    try {
      for (const name of readdirSync(dir)) {
        if (!name.endsWith(".json")) continue;
        const raw = JSON.parse(readFileSync(join(dir, name), "utf8")) as Omit<RoomState, "turns" | "approvals">;
        if (raw?.room?.id && !this.rooms.has(raw.room.id)) this.rooms.set(raw.room.id, { ...raw, turns: new Map(), approvals: new Map() });
      }
    } catch { /* a damaged cache is rebuilt by sync */ }
  }

  /** Leaving or being removed deletes the local copy (plan 3.3 item 5). */
  private forget(roomId: string): void {
    this.rooms.delete(roomId);
    rmSync(join(this.cacheDir(), `${roomId}.json`), { force: true });
    rmSync(join(this.deps.dataDir, "team-rooms", "work", roomId), { recursive: true, force: true });
    this.deps.forgotRoom?.(roomId);
  }

  /** Test hook: whether the service is connected. */
  isStarted(): boolean {
    return this.started && this.session !== null;
  }
}
