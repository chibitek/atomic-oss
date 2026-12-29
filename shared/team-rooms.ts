// Team Room rules (docs/chibitek/team-room-plan.md). Pure and dependency
// free: the same file runs in Atomic (server and renderer) and, copied
// byte for byte, in the atomic-rooms Edge Function
// (supabase/atomic-rooms/functions/rooms-api/team-rooms.ts; a test keeps the
// two identical). Every refusal carries a stable `code` the app translates
// and a plain English `reason` the backend returns.

/** v1 limits (plan Section 2). */
export const ROOM_MAX_PEOPLE = 20;
export const ROOM_MAX_BOTS = 20;
export const ROOM_TITLE_MAX = 120;
export const ROOM_MESSAGE_MAX = 20_000;
/** A queued turn whose host never claimed it expires after this long. */
export const TURN_CLAIM_TIMEOUT_MS = 10 * 60_000;
/** Approvals expire after 24 hours (plan 5.4). */
export const APPROVAL_TTL_MS = 24 * 60 * 60_000;
/** A bot is available when its host was seen within this window (plan 7). */
export const PRESENCE_FRESH_MS = 2 * 60_000;
export const PRESENCE_HEARTBEAT_MS = 60_000;
export const DEFAULT_DAILY_TURN_CAP = 25;
/** Staff Channels are not part of the open-source edition. */ export const STAFF_REALM = "";
/** How many times one person's request may pass from Chibi to Chibi before a
 * person has to pick it up. Also a check constraint on room_turns.depth. */
export const CHANNEL_HANDOFF_DEPTH = 4;

/** Same-company HIPAA rooms wait for the Supabase HIPAA add-on and a BAA on
 * atomic-rooms (decision 7). Until then a HIPAA realm cannot use rooms at
 * all. Flipping this is the only change needed once the BAA is signed. */
export const HIPAA_ROOMS_AVAILABLE = false;

// ── Invite links ────────────────────────────────────────────────────────

export const INVITE_EXPIRY_DAYS = [1, 7, 30] as const;
export type InviteExpiryDays = typeof INVITE_EXPIRY_DAYS[number];
export const DEFAULT_INVITE_EXPIRY_DAYS: InviteExpiryDays = 7;
/** null = unlimited until expiry. */
export const INVITE_MAX_USES = [1, 10, null] as const;
export type InviteMaxUses = typeof INVITE_MAX_USES[number];
export const DEFAULT_INVITE_MAX_USES: InviteMaxUses = 10;
export const INVITE_LINK_BASE = "https://auth.example.invalid/atomic/join/";
/** 32 random bytes, base64url: 43 characters. */
export const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function inviteExpiryDays(value: unknown): InviteExpiryDays {
  return (INVITE_EXPIRY_DAYS as readonly unknown[]).includes(value) ? value as InviteExpiryDays : DEFAULT_INVITE_EXPIRY_DAYS;
}

export function inviteMaxUses(value: unknown): InviteMaxUses {
  if (value === undefined) return DEFAULT_INVITE_MAX_USES;
  return (INVITE_MAX_USES as readonly unknown[]).includes(value) ? value as InviteMaxUses : DEFAULT_INVITE_MAX_USES;
}

export function inviteLink(token: string): string {
  return `${INVITE_LINK_BASE}${token}`;
}

/** The token from a pasted link or a bare token; null when it is neither. */
export function inviteTokenFrom(input: string): string | null {
  const text = input.trim();
  const tail = text.startsWith(INVITE_LINK_BASE) ? text.slice(INVITE_LINK_BASE.length)
    : text.startsWith("chibi://join/") ? text.slice("chibi://join/".length)
      : text;
  const token = tail.split(/[?#/]/)[0] ?? "";
  return INVITE_TOKEN_PATTERN.test(token) ? token : null;
}

// ── The join rule (plan 4.3) ────────────────────────────────────────────

export type RealmPolicy = "link_open" | "same_realm" | "admin_allowed";

export type RefusalCode =
  | "not_signed_in"
  | "no_company"
  | "hipaa_unavailable"
  | "invite_not_found"
  | "invite_revoked"
  | "invite_expired"
  | "invite_used_up"
  | "removed"
  | "already_member"
  | "room_archived"
  | "room_full"
  | "realm_not_allowed"
  | "same_realm_only"
  | "hipaa_cross_company"
  | "private_bot"
  | "hipaa_bot_cross_company"
  | "bot_limit"
  | "not_bot_owner"
  | "not_room_owner"
  | "not_member"
  | "daily_cap";

export type Refusal = { ok: false; code: RefusalCode; reason: string };
export type Decision = { ok: true } | Refusal;

const refuse = (code: RefusalCode, reason: string): Refusal => ({ ok: false, code, reason });

export interface JoinRoom {
  homeRealm: string;
  homeRealmName?: string | null;
  realmPolicy: RealmPolicy;
  archived: boolean;
  /** Realms of the active members (null = no company). */
  memberRealms: (string | null)[];
  /** Whether any active member's realm is in HIPAA mode. */
  hasHipaaMember: boolean;
}

export interface JoinInvite {
  revokedAt: string | null;
  expiresAt: string;
  maxUses: number | null;
  uses: number;
  /** Narrows any policy when set (hook; v1 always null). */
  allowedRealms: string[] | null;
}

export interface JoinPerson {
  userId: string;
  /** Verified Stiki org id; null when the token carries none. */
  realm: string | null;
  hipaa: boolean;
  removed: boolean;
  alreadyMember: boolean;
}

/** An Administrator allowance from the room's home realm (hook; v3). */
export interface RealmAllowance {
  realm: string;
  allowedRealm: string | null;
  allowedUser: string | null;
  appliesToHipaa: boolean;
  revokedAt: string | null;
}

export interface JoinOptions {
  now: number;
  allowances?: RealmAllowance[];
  /** Overrides HIPAA_ROOMS_AVAILABLE in tests of the later branches. */
  hipaaRoomsAvailable?: boolean;
  maxPeople?: number;
}

function allowanceFor(room: JoinRoom, person: JoinPerson, allowances: RealmAllowance[], hipaa: boolean): boolean {
  return allowances.some((row) => row.revokedAt === null
    && row.realm === room.homeRealm
    && (!hipaa || row.appliesToHipaa)
    && ((row.allowedRealm !== null && row.allowedRealm === person.realm) || (row.allowedUser !== null && row.allowedUser === person.userId)));
}

/** Validates the invite link alone (also used by the join preview). */
export function inviteUsable(invite: JoinInvite | null, now: number): Decision {
  if (!invite) return refuse("invite_not_found", "This invite link is not valid.");
  if (invite.revokedAt) return refuse("invite_revoked", "This invite link was turned off by the room owner.");
  if (Date.parse(invite.expiresAt) <= now) return refuse("invite_expired", "This invite link has expired.");
  if (invite.maxUses !== null && invite.uses >= invite.maxUses) return refuse("invite_used_up", "This invite link has been used the most times it allows.");
  return { ok: true };
}

/** Every join and every reconnect goes through here. `person` is null when
 * nobody is signed in to Stiki. */
export function canJoin(room: JoinRoom, invite: JoinInvite | null, person: JoinPerson | null, options: JoinOptions): Decision {
  const allowances = options.allowances ?? [];
  const hipaaAvailable = options.hipaaRoomsAvailable ?? HIPAA_ROOMS_AVAILABLE;
  const maxPeople = options.maxPeople ?? ROOM_MAX_PEOPLE;

  const link = inviteUsable(invite, options.now);
  if (!link.ok) return link;
  if (!person) return refuse("not_signed_in", "Sign in to Chibitek to join Team Rooms.");
  if (!person.realm) return refuse("no_company", "Team Rooms need a company account. Your Chibitek sign-in has no company.");
  if (person.hipaa && !hipaaAvailable) return refuse("hipaa_unavailable", "Team Rooms are not available for HIPAA workspaces yet.");
  if (person.removed) return refuse("removed", "The room owner removed you from this room.");
  if (person.alreadyMember) return refuse("already_member", "You are already in this room.");
  if (room.archived) return refuse("room_archived", "This room was closed by its owner.");
  if (room.memberRealms.length >= maxPeople) return refuse("room_full", `This room already has ${maxPeople} people.`);

  // Realm policy. link_open is the only one v1 exposes.
  const sameRealm = person.realm === room.homeRealm;
  if (room.realmPolicy === "same_realm" && !sameRealm) {
    return refuse("same_realm_only", `This room is limited to ${room.homeRealmName || "its owner's company"}.`);
  }
  if (room.realmPolicy === "admin_allowed" && !sameRealm && !allowanceFor(room, person, allowances, false)) {
    return refuse("same_realm_only", `This room is limited to ${room.homeRealmName || "its owner's company"} and the companies its Administrator allows.`);
  }
  if (invite!.allowedRealms && !invite!.allowedRealms.includes(person.realm)) {
    return refuse("realm_not_allowed", "This invite link is for other companies.");
  }

  // HIPAA (plan 3.3 item 4): no HIPAA realm in a room with another realm,
  // either way round, unless a HIPAA allowance exists (later).
  const otherRealmPresent = room.memberRealms.some((realm) => realm !== person.realm);
  const hipaaConflict = (person.hipaa && otherRealmPresent)
    || (room.hasHipaaMember && !room.memberRealms.includes(person.realm));
  if (hipaaConflict && !allowanceFor(room, person, allowances, true)) {
    return refuse("hipaa_cross_company", "This room cannot mix a HIPAA workspace with other companies.");
  }
  return { ok: true };
}

/** A person creating a room or an invite link. */
export function canUseRooms(person: { realm: string | null; hipaa: boolean } | null, options: { hipaaRoomsAvailable?: boolean } = {}): Decision {
  if (!person) return refuse("not_signed_in", "Sign in to Chibitek to use Team Rooms.");
  if (!person.realm) return refuse("no_company", "Team Rooms need a company account. Your Chibitek sign-in has no company.");
  if (person.hipaa && !(options.hipaaRoomsAvailable ?? HIPAA_ROOMS_AVAILABLE)) return refuse("hipaa_unavailable", "Team Rooms are not available for HIPAA workspaces yet.");
  return { ok: true };
}

// ── Companies in a room ─────────────────────────────────────────────────

export interface RoomMemberRealm { realm: string | null; realmName: string | null }

/** More than one realm (no company counts as another company). */
export function isCrossCompany(members: RoomMemberRealm[]): boolean {
  return new Set(members.map((member) => member.realm ?? "none")).size > 1;
}

/** Every member is Chibitek staff, by verified company id. */
export function isStaffOnly(members: Pick<RoomMemberRealm, "realm">[]): boolean {
  return STAFF_REALM !== "" && members.length > 0 && members.every((member) => member.realm === STAFF_REALM);
}

/** Company names for the banner, in first-seen order. */
export function companyNames(members: RoomMemberRealm[], noCompany = "No company"): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const member of members) {
    const key = member.realm ?? "none";
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(member.realm ? (member.realmName?.trim() || noCompany) : noCompany);
  }
  return names;
}

// ── Bots in a room ──────────────────────────────────────────────────────

export interface RoomBotCandidate {
  /** The Private Bot (shared/personal-bot.ts isPersonalBot). */
  private: boolean;
  hipaa: boolean;
}

/** Whether a member may add this bot to this room. */
export function canAddBot(bot: RoomBotCandidate, room: { crossCompany: boolean; activeBots: number; isMember: boolean }, maxBots = ROOM_MAX_BOTS): Decision {
  if (!room.isMember) return refuse("not_member", "Only people in this room can add bots to it.");
  if (bot.private) return refuse("private_bot", "Your Private Bot stays out of Team Rooms.");
  if (bot.hipaa && room.crossCompany) return refuse("hipaa_bot_cross_company", "A HIPAA bot cannot join a room with other companies.");
  if (room.activeBots >= maxBots) return refuse("bot_limit", `This room already has ${maxBots} bots.`);
  return { ok: true };
}

// ── What a bot may share (plan 5.3) ─────────────────────────────────────

export const SHARE_CATEGORIES = ["tasks", "freeBusy", "memories", "accounts", "files", "paw", "connections"] as const;
export type ShareCategory = typeof SHARE_CATEGORIES[number];
export type SharePolicy = Record<ShareCategory, boolean>;

export const SAME_COMPANY_SHARE: Readonly<SharePolicy> = Object.freeze({ tasks: true, freeBusy: true, memories: false, accounts: false, files: false, paw: false, connections: false });
export const CROSS_COMPANY_SHARE: Readonly<SharePolicy> = Object.freeze({ tasks: false, freeBusy: false, memories: false, accounts: false, files: false, paw: false, connections: false });
/** A Channel of Chibitek staff: everything but the computer's files, which no
 * Channel ever opens. The owner may turn each category off. */
export const STAFF_CHANNEL_SHARE: Readonly<SharePolicy> = Object.freeze({ ...CROSS_COMPANY_SHARE });
export const ROOM_SHARE_CATEGORIES: readonly ShareCategory[] = ["tasks", "freeBusy", "memories", "accounts", "files"];
export const CHANNEL_SHARE_CATEGORIES: readonly ShareCategory[] = ["tasks", "freeBusy", "paw", "memories", "accounts", "connections"];

export function defaultSharePolicy(crossCompany: boolean): SharePolicy {
  return { ...(crossCompany ? CROSS_COMPANY_SHARE : SAME_COMPANY_SHARE) };
}

function storedOver(base: SharePolicy, raw: unknown): SharePolicy {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return base;
  const value = raw as Record<string, unknown>;
  for (const key of SHARE_CATEGORIES) if (typeof value[key] === "boolean") base[key] = value[key] as boolean;
  return base;
}

/** A stored policy read leniently: anything missing or malformed falls
 * back to the defaults for the room's current company mix. */
export function sharePolicy(raw: unknown, crossCompany: boolean): SharePolicy {
  return storedOver(defaultSharePolicy(crossCompany), raw);
}

/** Nothing beyond the room's messages and the bot's own instructions. */
export function sharesNothing(policy: SharePolicy): boolean {
  return SHARE_CATEGORIES.every((key) => !policy[key]);
}

// ── Mentions and turns (plan 5.1, 5.2) ──────────────────────────────────

export type AuthorKind = "human" | "bot" | "system";

export interface DispatchMessage {
  authorKind: AuthorKind;
  mentions: string[];
  deleted?: boolean;
  /** Set for a Chibi's reply in a staff-only Channel: which Chibi wrote it,
   * and how many times its request had already been passed on. */
  staffChannelReply?: { botId: string; depth: number };
}

/** One turn per distinct mentioned active bot. A person's message always
 * starts them; a Chibi's reply only in a staff-only Channel, never for
 * itself, and only while the request has hand-offs left. */
export function turnsToStart(message: DispatchMessage, activeBotIds: Iterable<string>): string[] {
  if (message.deleted) return [];
  const reply = undefined as DispatchMessage["staffChannelReply"];
  if (message.authorKind !== "human" && (!reply || reply.depth >= CHANNEL_HANDOFF_DEPTH)) return [];
  const active = new Set(activeBotIds);
  return [...new Set(message.mentions)].filter((id) => active.has(id) && id !== reply?.botId);
}

export interface MentionableBot { id: string; displayName: string }

/** Room bot ids mentioned in `body` as `@<display name>`, longest name
 * first so "@Chibi · Mike" wins over "@Chibi". Case-insensitive; the
 * mention must start the text or follow whitespace or punctuation. */
export function mentionedBots(body: string, bots: MentionableBot[]): string[] {
  const text = body.toLocaleLowerCase();
  const found: string[] = [];
  const sorted = [...bots].sort((a, b) => b.displayName.length - a.displayName.length);
  const taken: [number, number][] = [];
  for (const bot of sorted) {
    const needle = `@${bot.displayName.toLocaleLowerCase()}`;
    let from = 0;
    for (;;) {
      const at = text.indexOf(needle, from);
      if (at < 0) break;
      from = at + needle.length;
      const before = at === 0 ? "" : text[at - 1]!;
      const after = text[at + needle.length] ?? "";
      if (before && !/[\s([{"'“‘,;:]/u.test(before)) continue;
      if (after && /[\p{L}\p{N}_]/u.test(after)) continue;
      if (taken.some(([start, end]) => at < end && start < at + needle.length)) continue;
      taken.push([at, at + needle.length]);
      if (!found.includes(bot.id)) found.push(bot.id);
    }
  }
  return found;
}

/** "Acquisition Bot · Kevin". */
export function roomBotLabel(botName: string, ownerName: string): string {
  const owner = ownerName.trim().split(/\s+/)[0] || ownerName.trim();
  return owner ? `${botName.trim()} · ${owner}` : botName.trim();
}

/** Whether another member's request still fits under the bot's daily cap.
 * The owner's own requests never count. */
export function underDailyCap(input: { requestedBy: string; ownerUserId: string; cap: number; othersTodaySoFar: number }): Decision {
  if (input.requestedBy === input.ownerUserId) return { ok: true };
  if (input.othersTodaySoFar >= input.cap) return refuse("daily_cap", "This bot has answered as many requests from others today as its owner allows.");
  return { ok: true };
}

/** Auto-approve and "always allow" apply only to the bot owner's own
 * requests (plan 5.4). */
export function mayAutoApprove(input: { requestedBy: string; ownerUserId: string }): boolean {
  return input.requestedBy === input.ownerUserId;
}

/** Whether a bot's host counts as present. */
export function botAvailable(lastSeen: string | number | null | undefined, now: number): boolean {
  if (lastSeen === null || lastSeen === undefined) return false;
  const at = typeof lastSeen === "number" ? lastSeen : Date.parse(lastSeen);
  return Number.isFinite(at) && now - at <= PRESENCE_FRESH_MS;
}

/** Stored by rooms-api; legacy room sources have no channel marker. */
export function isChannel(source: unknown): boolean {
  return !!source && typeof source === "object" && !Array.isArray(source)
    && (source as Record<string, unknown>).kind === "channel";
}

/** What a bot may use in this room. A Channel shares only while everyone in
 * it is Chibitek staff; any other Channel shares nothing, whatever is stored. */
export function roomSharePolicy(source: unknown, raw: unknown, company: { crossCompany: boolean; staffOnly: boolean }): SharePolicy {
  if (!isChannel(source)) return { ...sharePolicy(raw, company.crossCompany), paw: false, connections: false };
  if (!company.staffOnly) return { ...CROSS_COMPANY_SHARE };
  return { ...storedOver({ ...STAFF_CHANNEL_SHARE }, raw), files: false };
}

export const WITHHELD_REPLY = "This answer was held back: someone from another company joined while it was being written.";

/** What a finished turn posts, and the Chibis it asks. `staffSharing` is
 * whether the turn started with staff sharing; `staffNow` whether the Channel
 * is still staff only. */
export function channelReply(input: { reply: string; ok: boolean; staffSharing: boolean; staffNow: boolean; botId: string; bots: MentionableBot[] }): { body: string; mentions: string[] } {
  if (input.staffSharing && !input.staffNow) return { body: WITHHELD_REPLY, mentions: [] };
  const mentions = input.ok && input.staffNow ? mentionedBots(input.reply, input.bots).filter((id) => id !== input.botId) : [];
  return { body: input.reply, mentions };
}
