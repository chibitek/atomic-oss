import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  CROSS_COMPANY_SHARE, DEFAULT_INVITE_EXPIRY_DAYS, DEFAULT_INVITE_MAX_USES, HIPAA_ROOMS_AVAILABLE, SAME_COMPANY_SHARE,
  botAvailable, canAddBot, canJoin, canUseRooms, companyNames, defaultSharePolicy, inviteExpiryDays, inviteLink,
  inviteMaxUses, inviteTokenFrom, inviteUsable, isCrossCompany, mayAutoApprove, mentionedBots, roomBotLabel,
  sharePolicy, sharesNothing, turnsToStart, underDailyCap,
  type JoinInvite, type JoinPerson, type JoinRoom,
} from "./team-rooms.ts";

const NOW = Date.parse("2026-10-02T12:00:00Z");
const A = "aaaaaaaa-0000-4000-8000-000000000001";
const B = "bbbbbbbb-0000-4000-8000-000000000002";
const C = "cccccccc-0000-4000-8000-000000000003";

const room = (over: Partial<JoinRoom> = {}): JoinRoom => ({
  homeRealm: A, homeRealmName: "Moveen", realmPolicy: "link_open", archived: false, memberRealms: [A], hasHipaaMember: false, ...over,
});
const invite = (over: Partial<JoinInvite> = {}): JoinInvite => ({
  revokedAt: null, expiresAt: new Date(NOW + 86_400_000).toISOString(), maxUses: 10, uses: 0, allowedRealms: null, ...over,
});
const person = (over: Partial<JoinPerson> = {}): JoinPerson => ({
  userId: "u-mike", realm: B, hipaa: false, removed: false, alreadyMember: false, ...over,
});
const code = (decision: ReturnType<typeof canJoin>) => decision.ok ? "ok" : decision.code;

describe("invite links", () => {
  it("default to 7 days and 10 uses, and accept only the offered choices", () => {
    expect(DEFAULT_INVITE_EXPIRY_DAYS).toBe(7);
    expect(DEFAULT_INVITE_MAX_USES).toBe(10);
    expect(inviteExpiryDays(undefined)).toBe(7);
    expect(inviteExpiryDays(1)).toBe(1);
    expect(inviteExpiryDays(30)).toBe(30);
    expect(inviteExpiryDays(365)).toBe(7);
    expect(inviteMaxUses(undefined)).toBe(10);
    expect(inviteMaxUses(1)).toBe(1);
    expect(inviteMaxUses(null)).toBeNull();
    expect(inviteMaxUses(500)).toBe(10);
  });

  it("reads a token from a link, a deep link or a bare token, and nothing else", () => {
    const token = "A".repeat(43);
    expect(inviteTokenFrom(inviteLink(token))).toBe(token);
    expect(inviteLink(token)).toBe(`https://auth.example.invalid/atomic/join/${token}`);
    expect(inviteTokenFrom(`chibi://join/${token}`)).toBe(token);
    expect(inviteTokenFrom(`  ${token}  `)).toBe(token);
    expect(inviteTokenFrom(`${inviteLink(token)}?utm=x`)).toBe(token);
    expect(inviteTokenFrom("https://evil.example/atomic/join/" + token + "x")).toBeNull();
    expect(inviteTokenFrom("short")).toBeNull();
  });

  it("refuse when revoked, expired or used up", () => {
    expect(code(canJoin(room(), null, person(), { now: NOW }))).toBe("invite_not_found");
    expect(code(canJoin(room(), invite({ revokedAt: new Date(NOW).toISOString() }), person(), { now: NOW }))).toBe("invite_revoked");
    expect(code(canJoin(room(), invite({ expiresAt: new Date(NOW - 1).toISOString() }), person(), { now: NOW }))).toBe("invite_expired");
    expect(code(canJoin(room(), invite({ maxUses: 1, uses: 1 }), person(), { now: NOW }))).toBe("invite_used_up");
    expect(code(canJoin(room(), invite({ maxUses: null, uses: 999 }), person(), { now: NOW }))).toBe("ok");
    expect(inviteUsable(invite(), NOW)).toEqual({ ok: true });
  });
});

describe("canJoin", () => {
  it("requires a Stiki sign-in with a company (decision 5)", () => {
    expect(code(canJoin(room(), invite(), null, { now: NOW }))).toBe("not_signed_in");
    expect(code(canJoin(room(), invite(), person({ realm: null }), { now: NOW }))).toBe("no_company");
  });

  it("keeps HIPAA realms out of rooms until the BAA covers atomic-rooms (decision 7)", () => {
    expect(HIPAA_ROOMS_AVAILABLE).toBe(false);
    expect(code(canJoin(room(), invite(), person({ hipaa: true, realm: A }), { now: NOW }))).toBe("hipaa_unavailable");
    expect(canUseRooms({ realm: A, hipaa: true })).toMatchObject({ ok: false, code: "hipaa_unavailable" });
    expect(canUseRooms({ realm: A, hipaa: false })).toEqual({ ok: true });
    expect(canUseRooms(null)).toMatchObject({ code: "not_signed_in" });
    expect(canUseRooms({ realm: null, hipaa: false })).toMatchObject({ code: "no_company" });
  });

  it("refuses a removed person, a member, a closed room and a full room", () => {
    expect(code(canJoin(room(), invite(), person({ removed: true }), { now: NOW }))).toBe("removed");
    expect(code(canJoin(room(), invite(), person({ alreadyMember: true }), { now: NOW }))).toBe("already_member");
    expect(code(canJoin(room({ archived: true }), invite(), person(), { now: NOW }))).toBe("room_archived");
    expect(code(canJoin(room({ memberRealms: Array(20).fill(A) }), invite(), person(), { now: NOW }))).toBe("room_full");
  });

  it("link_open (v1) admits any company", () => {
    expect(canJoin(room(), invite(), person(), { now: NOW })).toEqual({ ok: true });
  });

  it("same_realm (later) admits only the owner's company", () => {
    expect(code(canJoin(room({ realmPolicy: "same_realm" }), invite(), person(), { now: NOW }))).toBe("same_realm_only");
    expect(canJoin(room({ realmPolicy: "same_realm" }), invite(), person({ realm: A }), { now: NOW })).toEqual({ ok: true });
    const refused = canJoin(room({ realmPolicy: "same_realm" }), invite(), person(), { now: NOW });
    expect(refused.ok ? "" : refused.reason).toBe("This room is limited to Moveen.");
  });

  it("admin_allowed (later) admits companies or people an Administrator allowed", () => {
    const policy = room({ realmPolicy: "admin_allowed" });
    expect(code(canJoin(policy, invite(), person(), { now: NOW }))).toBe("same_realm_only");
    const allowRealm = { realm: A, allowedRealm: B, allowedUser: null, appliesToHipaa: false, revokedAt: null };
    expect(canJoin(policy, invite(), person(), { now: NOW, allowances: [allowRealm] })).toEqual({ ok: true });
    const allowUser = { realm: A, allowedRealm: null, allowedUser: "u-mike", appliesToHipaa: false, revokedAt: null };
    expect(canJoin(policy, invite(), person(), { now: NOW, allowances: [allowUser] })).toEqual({ ok: true });
    expect(code(canJoin(policy, invite(), person(), { now: NOW, allowances: [{ ...allowRealm, revokedAt: "x" }] }))).toBe("same_realm_only");
    // Only the room's home realm can allow.
    expect(code(canJoin(policy, invite(), person(), { now: NOW, allowances: [{ ...allowRealm, realm: C }] }))).toBe("same_realm_only");
  });

  it("an invite's allowed_realms narrows any policy", () => {
    expect(code(canJoin(room(), invite({ allowedRealms: [C] }), person(), { now: NOW }))).toBe("realm_not_allowed");
    expect(canJoin(room(), invite({ allowedRealms: [B] }), person(), { now: NOW })).toEqual({ ok: true });
  });

  it("refuses every HIPAA cross-company case once HIPAA rooms exist", () => {
    const options = { now: NOW, hipaaRoomsAvailable: true };
    // A HIPAA person into a room with another company.
    expect(code(canJoin(room(), invite(), person({ hipaa: true }), options))).toBe("hipaa_cross_company");
    // Anyone from another company into a room with a HIPAA member.
    expect(code(canJoin(room({ hasHipaaMember: true }), invite(), person(), options))).toBe("hipaa_cross_company");
    // Same company is fine either way.
    expect(canJoin(room({ hasHipaaMember: true }), invite(), person({ realm: A }), options)).toEqual({ ok: true });
    expect(canJoin(room(), invite(), person({ realm: A, hipaa: true }), options)).toEqual({ ok: true });
    // Only an allowance that applies to HIPAA overrides.
    const allowance = { realm: A, allowedRealm: B, allowedUser: null, appliesToHipaa: false, revokedAt: null };
    expect(code(canJoin(room({ hasHipaaMember: true }), invite(), person(), { ...options, allowances: [allowance] }))).toBe("hipaa_cross_company");
    expect(canJoin(room({ hasHipaaMember: true }), invite(), person(), { ...options, allowances: [{ ...allowance, appliesToHipaa: true }] })).toEqual({ ok: true });
  });
});

describe("companies", () => {
  it("counts no company as another company and names them for the banner", () => {
    expect(isCrossCompany([{ realm: A, realmName: "Moveen" }, { realm: A, realmName: "Moveen" }])).toBe(false);
    expect(isCrossCompany([{ realm: A, realmName: "Moveen" }, { realm: B, realmName: "Chibitek" }])).toBe(true);
    expect(isCrossCompany([{ realm: A, realmName: "Moveen" }, { realm: null, realmName: null }])).toBe(true);
    expect(companyNames([{ realm: A, realmName: "Moveen" }, { realm: B, realmName: "Chibitek" }, { realm: A, realmName: "Moveen" }]))
      .toEqual(["Moveen", "Chibitek"]);
  });
});

describe("bots in a room", () => {
  const ok = { crossCompany: false, activeBots: 0, isMember: true };
  it("never admits the Private Bot", () => {
    expect(canAddBot({ private: true, hipaa: false }, ok)).toMatchObject({ ok: false, code: "private_bot" });
    expect(canAddBot({ private: true, hipaa: false }, { ...ok, crossCompany: true })).toMatchObject({ code: "private_bot" });
  });
  it("keeps HIPAA bots out of cross-company rooms, enforces the limit and membership", () => {
    expect(canAddBot({ private: false, hipaa: true }, { ...ok, crossCompany: true })).toMatchObject({ code: "hipaa_bot_cross_company" });
    expect(canAddBot({ private: false, hipaa: true }, ok)).toEqual({ ok: true });
    expect(canAddBot({ private: false, hipaa: false }, { ...ok, activeBots: 20 })).toMatchObject({ code: "bot_limit" });
    expect(canAddBot({ private: false, hipaa: false }, { ...ok, isMember: false })).toMatchObject({ code: "not_member" });
  });
  it("labels a bot with its owner's first name", () => {
    expect(roomBotLabel("Acquisition Bot", "Kevin Smith")).toBe("Acquisition Bot · Kevin");
  });
});

describe("what a bot may share", () => {
  it("defaults: same company tasks and free/busy, cross company nothing", () => {
    expect(defaultSharePolicy(false)).toEqual(SAME_COMPANY_SHARE);
    expect(SAME_COMPANY_SHARE).toEqual({ tasks: true, freeBusy: true, memories: false, accounts: false, files: false });
    expect(defaultSharePolicy(true)).toEqual(CROSS_COMPANY_SHARE);
    expect(sharesNothing(defaultSharePolicy(true))).toBe(true);
  });
  it("reads stored settings leniently", () => {
    expect(sharePolicy({}, true)).toEqual(CROSS_COMPANY_SHARE);
    expect(sharePolicy({ memories: true, files: "yes" }, true)).toEqual({ ...CROSS_COMPANY_SHARE, memories: true });
    expect(sharePolicy(null, false)).toEqual(SAME_COMPANY_SHARE);
  });
});

describe("mention-only turns, no loops", () => {
  it("starts one turn per mentioned active bot, only from a human", () => {
    expect(turnsToStart({ authorKind: "human", mentions: [] }, ["b1"])).toEqual([]);
    expect(turnsToStart({ authorKind: "human", mentions: ["b1", "b1", "gone"] }, ["b1"])).toEqual(["b1"]);
    expect(turnsToStart({ authorKind: "bot", mentions: ["b1"] }, ["b1"])).toEqual([]);
    expect(turnsToStart({ authorKind: "system", mentions: ["b1"] }, ["b1"])).toEqual([]);
    expect(turnsToStart({ authorKind: "human", mentions: ["b1"], deleted: true }, ["b1"])).toEqual([]);
  });

  it("finds @mentions by display name, longest first, at word boundaries", () => {
    const bots = [{ id: "chibi-mike", displayName: "Chibi · Mike" }, { id: "chibi", displayName: "Chibi" }, { id: "acq", displayName: "Acquisition Bot · Kevin" }];
    expect(mentionedBots("@Chibi · Mike what's up", bots)).toEqual(["chibi-mike"]);
    expect(mentionedBots("ask @chibi and @Acquisition Bot · Kevin", bots).sort()).toEqual(["acq", "chibi"]);
    expect(mentionedBots("email me@chibi.com", bots)).toEqual([]);
    expect(mentionedBots("@Chibiness", bots)).toEqual([]);
    expect(mentionedBots("no mention", bots)).toEqual([]);
  });

  it("caps others' requests per day, never the owner's", () => {
    expect(underDailyCap({ requestedBy: "kevin", ownerUserId: "kevin", cap: 0, othersTodaySoFar: 99 })).toEqual({ ok: true });
    expect(underDailyCap({ requestedBy: "mike", ownerUserId: "kevin", cap: 25, othersTodaySoFar: 24 })).toEqual({ ok: true });
    expect(underDailyCap({ requestedBy: "mike", ownerUserId: "kevin", cap: 25, othersTodaySoFar: 25 })).toMatchObject({ code: "daily_cap" });
  });

  it("auto-approves only the owner's own requests", () => {
    expect(mayAutoApprove({ requestedBy: "kevin", ownerUserId: "kevin" })).toBe(true);
    expect(mayAutoApprove({ requestedBy: "mike", ownerUserId: "kevin" })).toBe(false);
  });

  it("calls a bot away when its host has not been seen for two minutes", () => {
    expect(botAvailable(NOW - 60_000, NOW)).toBe(true);
    expect(botAvailable(new Date(NOW - 121_000).toISOString(), NOW)).toBe(false);
    expect(botAvailable(null, NOW)).toBe(false);
  });
});

describe("the backend runs the same rules", () => {
  it("deploys a byte-identical copy of this file", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const mine = readFileSync(join(here, "team-rooms.ts"), "utf8");
    const deployed = readFileSync(join(here, "..", "supabase", "atomic-rooms", "functions", "rooms-api", "team-rooms.ts"), "utf8");
    expect(deployed).toBe(mine);
  });
});
