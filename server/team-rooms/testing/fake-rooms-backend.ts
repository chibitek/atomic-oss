// An in-memory stand-in for the atomic-rooms project, for tests only: the
// rooms-api routes Atomic calls and just enough PostgREST (eq, neq, in, is,
// gt filters; order by seq). It applies the same membership rule RLS does
// (a person sees rows of rooms they are an active member of) and the same
// dispatch rule the database trigger does (a human mention of an active bot
// queues a turn; a Chibi's mention does in a staff-only Channel). The real rules are tested against the real project by
// supabase/atomic-rooms/tests/.
import { randomUUID } from "node:crypto";

import { canAddBot, channelReply, defaultSharePolicy, isChannel, isCrossCompany, isStaffOnly, roomBotLabel, turnsToStart } from "../../../shared/team-rooms.ts";

type Row = Record<string, unknown>;

export interface FakePerson { id: string; name: string; realm: string; realmName: string }

export class FakeRoomsBackend {
  readonly tables: Record<string, Row[]> = {
    rooms: [], room_members: [], room_bots: [], room_messages: [], room_turns: [], room_approvals: [], room_presence: [], room_invites: [],
  };
  /** Storage, by object name. The same rules as the room-files policies: read
   * through a message you can see, remove only your own unposted upload. */
  readonly files = new Map<string, Uint8Array>();
  readonly calls: { route: string; user: string; body: Row }[] = [];
  private readonly sessions = new Map<string, FakePerson>();
  private seq = new Map<string, number>();

  /** Stiki tokens this fake accepts, mapped to who they are. */
  private readonly people: Record<string, FakePerson>;

  constructor(people: Record<string, FakePerson>) {
    this.people = people;
  }

  /** As if the person had signed in: a rooms token for them. */
  tokenFor(stikiToken: string): string {
    const person = this.people[stikiToken];
    if (!person) throw new Error("unknown person");
    const token = `rooms-${randomUUID()}`;
    this.sessions.set(token, person);
    return token;
  }

  // ── Direct setup for tests ────────────────────────────────────────────

  addRoom(owner: FakePerson, title = "Acquisition"): string {
    const id = randomUUID();
    this.tables.rooms!.push({ id, title, created_by: owner.id, home_realm: owner.realm, home_realm_name: owner.realmName, include_history: true, source: null, created_at: new Date().toISOString(), archived_at: null });
    this.addMember(id, owner, "owner");
    return id;
  }

  addMember(roomId: string, person: FakePerson, role: "owner" | "member" = "member"): void {
    this.tables.room_members!.push({ room_id: roomId, user_id: person.id, display_name: person.name, realm: person.realm, realm_name: person.realmName, role, joined_at: new Date().toISOString(), joined_via: null, removed_at: null, last_read_seq: 0, notify: "mentions" });
  }

  addBot(roomId: string, owner: FakePerson, installId: string, localBotId: string, botName: string, share?: Row): string {
    const id = randomUUID();
    const cross = this.crossCompany(roomId);
    this.tables.room_bots!.push({ id, room_id: roomId, owner_user_id: owner.id, host_install_id: installId, local_bot_id: localBotId, bot_name: botName, display_name: roomBotLabel(botName, owner.name), hipaa: false, share_policy: share ?? defaultSharePolicy(cross), daily_turn_cap: 25, added_at: new Date().toISOString(), removed_at: null });
    return id;
  }

  /** A human message, through the same dispatch rule as the trigger. */
  post(roomId: string, author: FakePerson, body: string, mentions: string[] = []): Row {
    return this.insertMessage({ room_id: roomId, author_kind: "human", author_user_id: author.id, body, mentions, client_msg_id: randomUUID() });
  }

  private staffChannel(roomId: string): boolean {
    return isChannel(this.tables.rooms!.find((row) => row.id === roomId)?.source)
      && isStaffOnly(this.active("room_members", roomId).map((m) => ({ realm: m.realm as string })));
  }

  private crossCompany(roomId: string): boolean {
    return isCrossCompany(this.active("room_members", roomId).map((m) => ({ realm: m.realm as string, realmName: m.realm_name as string })));
  }

  private active(table: string, roomId: string): Row[] {
    return this.tables[table]!.filter((row) => row.room_id === roomId && !row.removed_at);
  }

  private member(roomId: string, userId: string): Row | undefined {
    return this.active("room_members", roomId).find((m) => m.user_id === userId);
  }

  private insertMessage(row: Row): Row {
    const roomId = row.room_id as string;
    const seq = (this.seq.get(roomId) ?? 0) + 1;
    this.seq.set(roomId, seq);
    const activeBots = this.active("room_bots", roomId);
    const authorName = row.author_kind === "human"
      ? (this.member(roomId, row.author_user_id as string)?.display_name ?? "")
      : row.author_kind === "bot" ? (activeBots.find((b) => b.id === row.author_bot_id)?.display_name ?? "") : "";
    const message: Row = {
      id: randomUUID(), seq, author_user_id: null, author_bot_id: null, turn_id: null, reply_to: null, imported: false,
      created_at: new Date().toISOString(), edited_at: null, deleted_at: null, ...row,
      mentions: row.author_kind === "human" ? ((row.mentions as string[] | undefined) ?? []).filter((id) => activeBots.some((b) => b.id === id)) : (row.mentions ?? []),
      author_name: authorName,
    };
    this.tables.room_messages!.push(message);
    const source = this.tables.room_turns!.find((turn) => turn.id === message.turn_id);
    const reply = source && this.staffChannel(roomId) ? { botId: String(message.author_bot_id), depth: Number(source.depth) } : undefined;
    for (const botId of turnsToStart({ authorKind: message.author_kind as "human" | "bot", mentions: message.mentions as string[], ...(reply ? { staffChannelReply: reply } : {}) }, activeBots.map((b) => b.id as string))) {
      this.tables.room_turns!.push({ id: randomUUID(), room_id: roomId, bot_id: botId, trigger_message_id: message.id, requested_by: source?.requested_by ?? message.author_user_id, depth: reply ? reply.depth + 1 : 0, staff_sharing: false, status: "queued", claimed_by_install: null, usage: null, created_at: new Date().toISOString() });
    }
    return message;
  }

  // ── HTTP ──────────────────────────────────────────────────────────────

  /** A fetch implementation over this fake. */
  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Row : {};
    const auth = headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
    const reply = (status: number, data: unknown) => new Response(data === undefined ? null : JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
    const path = url.pathname;

    if (path === "/functions/v1/rooms-api/session") {
      const person = this.people[String(body.stiki_token)];
      if (!person) return reply(401, { error: "Your Chibitek sign-in could not be verified. Sign in again.", code: "not_signed_in" });
      return reply(200, { access_token: this.tokenFor(String(body.stiki_token)), expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: person.id, name: person.name, realm: person.realm, realm_name: person.realmName } });
    }
    const me = this.sessions.get(auth);
    if (!me) return reply(401, { error: "Your Team Rooms session expired. Sign in again.", code: "expired" });

    const object = /^\/storage\/v1\/object\/(?:authenticated\/)?room-files\/(([^/]+)\/([^/]+)\/([^/]+))$/.exec(path);
    if (object) {
      const [, name, roomId, uploader, fileId] = object as unknown as [string, string, string, string, string];
      const posted = this.tables.room_messages!.some((m) => m.room_id === roomId && m.author_user_id === uploader && !m.deleted_at && ((m.attachments ?? []) as Row[]).some((file) => file.id === fileId));
      const mine = uploader === me.id && Boolean(this.member(roomId, me.id));
      if (method === "POST") {
        if (!mine) return reply(403, { message: "new row violates row-level security policy" });
        this.files.set(name, init!.body as Uint8Array);
        return reply(200, { Key: name });
      }
      const bytes = this.files.get(name);
      if (!bytes || !(mine || (posted && this.member(roomId, me.id)))) return reply(400, { statusCode: "404", message: "Object not found" });
      if (method === "GET") return new Response(new Uint8Array(bytes), { status: 200 });
      if (posted || !mine) return reply(400, { message: "Object not found" });
      this.files.delete(name);
      return reply(200, { message: "Successfully deleted" });
    }
    if (path.startsWith("/functions/v1/rooms-api/")) {
      const route = path.slice("/functions/v1/rooms-api/".length);
      this.calls.push({ route, user: me.id, body });
      return this.route(route, me, body, reply);
    }
    if (path.startsWith("/rest/v1/")) {
      const table = path.slice("/rest/v1/".length);
      if (!this.tables[table]) return reply(404, { message: "no table" });
      if (method === "GET") return reply(200, this.query(table, url.searchParams, me));
      if (method === "POST" && table === "room_messages") {
        if (body.author_kind !== "human" || body.author_user_id !== me.id || !this.member(String(body.room_id), me.id)) return reply(403, { message: "new row violates row-level security policy", code: "42501" });
        const attachments = (body.attachments ?? []) as Row[];
        if (!attachments.every((file) => this.files.has(`${String(body.room_id)}/${me.id}/${String(file.id)}`))) return reply(400, { message: "attachments are not valid", code: "22023" });
        return reply(201, [this.insertMessage(body)]);
      }
      if (method === "POST" && table === "room_presence") {
        if (body.user_id !== me.id) return reply(403, { code: "42501" });
        const rows = this.tables.room_presence!;
        const at = rows.findIndex((r) => r.user_id === body.user_id && r.install_id === body.install_id);
        // As the real grants do: clients may insert a row, but an upsert that
        // lands on an existing row rewrites user_id and install_id, which
        // they hold no UPDATE privilege on.
        if (at >= 0 && url.searchParams.has("on_conflict")) return reply(403, { message: "permission denied for table room_presence", code: "42501" });
        if (at >= 0) return reply(409, { message: "duplicate key value violates unique constraint", code: "23505" });
        rows.push(body);
        return reply(201, [body]);
      }
      if (method === "PATCH") {
        const rows = this.query(table, url.searchParams, me);
        for (const row of rows) {
          if (table === "room_bots" && row.owner_user_id !== me.id) continue;
          if (table === "room_members" && row.user_id !== me.id) continue;
          if (table === "room_presence" && (row.user_id !== me.id || "user_id" in body || "install_id" in body)) continue;
          Object.assign(this.tables[table]!.find((r) => r === row || (r.id && r.id === row.id) || (r.room_id === row.room_id && r.user_id === row.user_id))!, body);
        }
        return reply(200, rows);
      }
    }
    return reply(404, { error: "not found" });
  };

  private query(table: string, params: URLSearchParams, me: FakePerson): Row[] {
    const visible = (row: Row) => {
      if (table === "room_presence") return true;
      const roomId = (table === "rooms" ? row.id : row.room_id) as string;
      return Boolean(this.member(roomId, me.id));
    };
    let rows = this.tables[table]!.filter(visible);
    for (const [key, raw] of params) {
      if (["select", "order", "limit", "on_conflict"].includes(key)) continue;
      const [op, ...rest] = raw.split(".");
      const value = rest.join(".");
      rows = rows.filter((row) => {
        const field = row[key];
        if (op === "eq") return String(field) === value;
        if (op === "neq") return String(field) !== value;
        if (op === "gt") return Number(field) > Number(value);
        if (op === "in") return value.replace(/^\(|\)$/g, "").split(",").includes(String(field));
        if (op === "is" && value === "null") return field === null || field === undefined;
        if (op === "not" && value === "is.null") return field !== null && field !== undefined;
        return true;
      });
    }
    if (table === "room_messages") rows = [...rows].sort((a, b) => Number(a.seq) - Number(b.seq));
    const limit = Number(params.get("limit"));
    return limit ? rows.slice(0, limit) : rows;
  }

  private route(route: string, me: FakePerson, body: Row, reply: (status: number, data: unknown) => Response): Response {
    const turns = this.tables.room_turns!;
    const bots = this.tables.room_bots!;
    switch (route) {
      case "channels/capabilities": return reply(200, { version: 1, chibiAdmission: false });
      case "rooms/create": {
        const id = this.addRoom(me, String(body.title));
        if (body.kind === "channel") this.tables.rooms!.find(row => row.id === id)!.source = { kind: "channel" };
        let botId: string | null = null;
        const bot = body.bot as Row | undefined;
        if (bot) {
          if (bot.private === true) return reply(403, { error: "Your Private Bot stays out of Team Rooms.", code: "private_bot" });
          botId = this.addBot(id, me, String(bot.install_id), String(bot.local_bot_id), String(bot.bot_name));
        }
        return reply(200, { room: this.tables.rooms!.find((r) => r.id === id), bot_id: botId });
      }
      case "bots/add": {
        const roomId = String(body.room_id);
        const decision = canAddBot({ private: body.private === true, hipaa: body.hipaa === true }, { crossCompany: this.crossCompany(roomId), activeBots: this.active("room_bots", roomId).length, isMember: Boolean(this.member(roomId, me.id)) });
        if (!decision.ok) return reply(403, { error: decision.reason, code: decision.code });
        return reply(200, { bot_id: this.addBot(roomId, me, String(body.install_id), String(body.local_bot_id), String(body.bot_name)) });
      }
      case "turns/claim": {
        const turn = turns.find((t) => t.id === body.turn_id);
        const bot = turn && bots.find((b) => b.id === turn.bot_id);
        if (!turn || !bot || bot.owner_user_id !== me.id || bot.host_install_id !== body.install_id) return reply(403, { error: "Only the bot owner's Atomic can answer for this bot.", code: "not_bot_owner" });
        if (turn.status !== "queued") return reply(200, { claimed: false });
        const staff = this.staffChannel(String(turn.room_id));
        Object.assign(turn, { status: "claimed", claimed_by_install: body.install_id, staff_sharing: staff });
        const requester = this.member(String(turn.room_id), String(turn.requested_by));
        return reply(200, { claimed: true, turn, bot, requested_by_name: requester?.display_name ?? null, cross_company: this.crossCompany(String(turn.room_id)), staff_channel: staff });
      }
      case "turns/status": {
        const turn = turns.find((t) => t.id === body.turn_id);
        if (turn) turn.status = body.status;
        return reply(200, { ok: true });
      }
      case "turns/finish": {
        const turn = turns.find((t) => t.id === body.turn_id);
        if (!turn || turn.claimed_by_install !== body.install_id) return reply(409, { error: "not running here", code: "not_bot_owner" });
        if (typeof body.body === "string" && body.body) {
          const posted = channelReply({
            reply: body.body, ok: body.status !== "failed", staffSharing: turn.staff_sharing === true, staffNow: this.staffChannel(String(turn.room_id)), botId: String(turn.bot_id),
            bots: this.active("room_bots", String(turn.room_id)).map((bot) => ({ id: String(bot.id), displayName: String(bot.display_name) })),
          });
          this.insertMessage({ room_id: turn.room_id, author_kind: "bot", author_user_id: me.id, author_bot_id: turn.bot_id, turn_id: turn.id, body: posted.body, mentions: posted.mentions, reply_to: turn.trigger_message_id, client_msg_id: `turn:${String(turn.id)}` });
        }
        Object.assign(turn, { status: body.status === "failed" ? "failed" : "done", usage: body.usage ?? null });
        return reply(200, { ok: true });
      }
      case "approvals/request": {
        const turn = turns.find((t) => t.id === body.turn_id);
        if (!turn) return reply(404, { error: "no turn" });
        const id = randomUUID();
        const bot = bots.find((b) => b.id === turn.bot_id)!;
        this.tables.room_approvals!.push({ id, room_id: turn.room_id, turn_id: turn.id, bot_id: turn.bot_id, approver_user_id: bot.owner_user_id, requested_by: turn.requested_by, summary: body.summary, action_hash: body.action_hash, status: "pending", created_at: new Date().toISOString() });
        turn.status = "waiting_approval";
        return reply(200, { approval_id: id });
      }
      case "approvals/decide": {
        const approval = this.tables.room_approvals!.find((a) => a.id === body.approval_id);
        if (!approval || approval.approver_user_id !== me.id) return reply(403, { error: "Only the bot's owner can decide this.", code: "not_bot_owner" });
        approval.status = body.decision;
        return reply(200, { ok: true });
      }
      case "leave": {
        const member = this.member(String(body.room_id), me.id);
        if (member) member.removed_at = new Date().toISOString();
        return reply(200, { ok: true });
      }
      case "audit/saved-to-nexus":
        return reply(200, { ok: true });
      default:
        return reply(404, { error: `fake has no ${route}` });
    }
  }
}
