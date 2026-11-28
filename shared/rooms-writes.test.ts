import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { archiveRoomWrites, finishTurnWrites, type RoomsStore, type StoreError, type StoreFilter, type StoreResult } from "./rooms-writes.ts";

type Row = Record<string, unknown>;

const TURN = "11111111-0000-4000-8000-00000000000a";
const ROOM = "22222222-0000-4000-8000-00000000000b";
const T1 = "2026-10-02T12:00:00.000Z";
const T2 = "2026-10-02T12:05:00.000Z";

/** In-memory stand-in for the tables these writes touch, with the real
 * schema's unique (room_id, client_msg_id) on room_messages. */
class FakeStore implements RoomsStore {
  tables: Record<string, Row[]> = { rooms: [], room_messages: [], room_turns: [], room_invites: [], room_approvals: [] };
  private failures = new Map<string, StoreError>();

  failOnce(op: string, error: StoreError): void {
    this.failures.set(op, error);
  }

  private takeFailure(op: string): StoreError | null {
    const error = this.failures.get(op) ?? null;
    if (error) this.failures.delete(op);
    return error;
  }

  private writeMessage(table: string, row: Row, ignoreDuplicates: boolean): StoreResult {
    const rows = this.tables[table]!;
    const duplicate = table === "room_messages" &&
      rows.some((r) => r.room_id === row.room_id && r.client_msg_id === row.client_msg_id);
    if (duplicate && !ignoreDuplicates) {
      return { data: null, error: { message: 'duplicate key value violates unique constraint "room_messages_room_id_client_msg_id_key"' } };
    }
    if (!duplicate) rows.push({ ...row });
    return { data: null, error: null };
  }

  from(table: string) {
    return {
      insert: (row: Row) => {
        const failure = this.takeFailure(`${table}.insert`);
        return Promise.resolve(failure ? { data: null, error: failure } : this.writeMessage(table, row, false));
      },
      upsert: (row: Row, options: { onConflict: string; ignoreDuplicates: boolean }) => {
        expect(options.onConflict).toBe("room_id,client_msg_id");
        return Promise.resolve(this.writeMessage(table, row, options.ignoreDuplicates));
      },
      update: (fields: Row) => fakeUpdate(this.tables[table]!, fields, this.takeFailure(`${table}.update`)),
    };
  }
}

/** A thenable filter chain like PostgREST's: filters registered before the
 * await apply to the one update that runs when the promise settles. */
function fakeUpdate(rows: Row[], fields: Row, failure: StoreError | null): StoreFilter {
  const wants: ((row: Row) => boolean)[] = [];
  let returning = false;
  const run = (): StoreResult => {
    if (failure) return { data: null, error: failure };
    const matched = rows.filter((row) => wants.every((want) => want(row)));
    for (const row of matched) Object.assign(row, fields);
    return { data: returning ? matched.map((row) => ({ id: row.id })) : null, error: null };
  };
  const filter: StoreFilter = Object.assign(Promise.resolve().then(run), {
    eq: (column: string, value: unknown) => {
      wants.push((row) => row[column] === value);
      return filter;
    },
    is: (column: string, value: unknown) => {
      wants.push((row) => (value === null ? row[column] === null || row[column] === undefined : row[column] === value));
      return filter;
    },
    select: (_columns: string) => {
      returning = true;
      return filter;
    },
  });
  return filter;
}

function seeded(): FakeStore {
  const store = new FakeStore();
  store.tables.room_turns.push({ id: TURN, room_id: ROOM, status: "running" });
  store.tables.rooms.push({ id: ROOM, archived_at: null });
  store.tables.room_invites.push({ id: "invite-1", room_id: ROOM, revoked_at: null, revoked_by: null });
  return store;
}

const finish = (store: FakeStore) => finishTurnWrites(store, {
  turnId: TURN, roomId: ROOM, botId: "bot-1", ownerUserId: "kevin", triggerMessageId: "msg-1",
  reply: "About $2M.", ok: true, usage: { engine: "fake" }, finishedAt: T1,
});

describe("finishTurnWrites", () => {
  it("posts the reply, finishes the turn and cancels pending approvals", async () => {
    const store = seeded();
    store.tables.room_approvals.push({ id: "appr-1", turn_id: TURN, status: "pending" });
    const result = await finish(store);
    expect(result.error).toBeNull();
    expect(store.tables.room_messages).toHaveLength(1);
    expect(store.tables.room_messages[0]).toMatchObject({
      room_id: ROOM, author_kind: "bot", turn_id: TURN, body: "About $2M.", reply_to: "msg-1", client_msg_id: `turn:${TURN}`,
    });
    expect(store.tables.room_turns[0]).toMatchObject({ status: "done", finished_at: T1 });
    expect(store.tables.room_approvals[0]).toMatchObject({ status: "cancelled", decided_at: T1 });
  });

  it("posts nothing when the turn failed with no reply", async () => {
    const store = seeded();
    const result = await finishTurnWrites(store, {
      turnId: TURN, roomId: ROOM, botId: "bot-1", ownerUserId: "kevin", triggerMessageId: "msg-1",
      reply: "", ok: false, usage: null, finishedAt: T1,
    });
    expect(result.error).toBeNull();
    expect(store.tables.room_messages).toHaveLength(0);
    expect(store.tables.room_turns[0]).toMatchObject({ status: "failed" });
  });

  it("completes a retry whose reply committed but whose turn update failed", async () => {
    const store = seeded();
    store.failOnce("room_turns.update", { message: "connection reset" });
    const first = await finish(store);
    expect(first).toEqual({ what: "finish", error: { message: "connection reset" } });
    expect(store.tables.room_messages).toHaveLength(1);
    expect(store.tables.room_turns[0]).toMatchObject({ status: "running" });

    const second = await finish(store);
    expect(second.error).toBeNull();
    expect(store.tables.room_messages).toHaveLength(1);
    expect(store.tables.room_turns[0]).toMatchObject({ status: "done", finished_at: T1 });
  });
});

const archive = (store: FakeStore, nowIso: string) => archiveRoomWrites(store, ROOM, { id: "kevin", name: "Kevin Test" }, nowIso);

describe("archiveRoomWrites", () => {
  it("archives, revokes the links and posts the closed-room line", async () => {
    const store = seeded();
    const result = await archive(store, T1);
    expect(result).toMatchObject({ archivedNow: true, error: null });
    expect(store.tables.rooms[0]!.archived_at).toBe(T1);
    expect(store.tables.room_invites[0]).toMatchObject({ revoked_at: T1, revoked_by: "kevin" });
    expect(store.tables.room_messages).toHaveLength(1);
    expect(store.tables.room_messages[0]).toMatchObject({
      author_kind: "system", body: "Kevin Test closed this room.", client_msg_id: `sys:archived:${ROOM}`,
    });
  });

  it("archiving an archived room keeps the first archived_at and the one closed-room line", async () => {
    const store = seeded();
    await archive(store, T1);
    const second = await archive(store, T2);
    expect(second.error).toBeNull();
    expect(second.archivedNow).toBe(false);
    expect(store.tables.rooms[0]!.archived_at).toBe(T1);
    expect(store.tables.room_messages).toHaveLength(1);
  });

  it("a retry that archived but failed before revoking still revokes the links", async () => {
    const store = seeded();
    store.failOnce("room_invites.update", { message: "connection reset" });
    const first = await archive(store, T1);
    expect(first).toEqual({ archivedNow: true, what: "revoke all", error: { message: "connection reset" } });
    expect(store.tables.rooms[0]!.archived_at).toBe(T1);

    const second = await archive(store, T2);
    expect(second.error).toBeNull();
    expect(store.tables.rooms[0]!.archived_at).toBe(T1);
    expect(store.tables.room_invites[0]).toMatchObject({ revoked_at: T2, revoked_by: "kevin" });
    expect(store.tables.room_messages).toHaveLength(1);
  });
});

describe("deployment", () => {
  it("deploys a byte-identical copy of this module", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const mine = readFileSync(join(here, "rooms-writes.ts"), "utf8");
    const deployed = readFileSync(join(here, "..", "supabase", "atomic-rooms", "functions", "rooms-api", "rooms-writes.ts"), "utf8");
    expect(deployed).toBe(mine);
  });
});
