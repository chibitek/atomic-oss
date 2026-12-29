// The rooms-api write sequences that clients retry: finishing a turn and
// archiving a room. Each one is several REST calls with no transaction, so a
// transient failure in the middle leaves the earlier writes committed, and the
// retry must complete the sequence instead of failing on what already exists.
// room_messages has unique (room_id, client_msg_id): these flows treat that
// key as an idempotency key, never as a reason to fail.
//
// The functions take only the slice of the Supabase client they use, so the
// tests (shared/rooms-writes.test.ts) stand in an in-memory store that
// enforces the unique key, without a database. Deployed as a byte-identical
// copy in supabase/atomic-rooms/functions/rooms-api/, like team-rooms.ts.
import { ROOM_MESSAGE_MAX } from "./team-rooms.ts";

type Row = Record<string, unknown>;

export interface StoreError { message: string }
export interface StoreResult { data: unknown; error: StoreError | null }
export interface StoreFilter extends PromiseLike<StoreResult> {
  eq(column: string, value: unknown): StoreFilter;
  is(column: string, value: unknown): StoreFilter;
  select(columns: string): PromiseLike<StoreResult>;
}
export interface StoreTable {
  update(fields: Row): StoreFilter;
  upsert(row: Row, options: { onConflict: string; ignoreDuplicates: boolean }): PromiseLike<StoreResult>;
}

/** Insert that treats the unique (room_id, client_msg_id) key as an
 * idempotency key: a row that is already there is left as it is. */
const postOnce = (messages: StoreTable, row: Row): PromiseLike<StoreResult> =>
  messages.upsert(row, { onConflict: "room_id,client_msg_id", ignoreDuplicates: true });
export interface RoomsStore { from(table: string): StoreTable }

/** One step failed; `what` labels it the way rooms-api's must() does. */
export interface WriteOutcome { what: string; error: StoreError | null }

export interface FinishedTurn {
  turnId: string;
  roomId: string;
  botId: string;
  ownerUserId: string;
  triggerMessageId: string;
  reply: string;
  /** Chibis the reply asks (channelReply); the dispatch trigger decides
   * whether each one starts a turn. Empty outside a staff-only Channel. */
  mentions: string[];
  ok: boolean;
  usage: unknown;
  finishedAt: string;
}

/** Posts the bot's reply (when there is one), marks the turn done or failed,
 * and cancels any approvals still waiting on it. A retry whose reply already
 * committed must not fail on the unique key, or the turn stays `running`
 * until the expiry sweep. */
export async function finishTurnWrites(store: RoomsStore, turn: FinishedTurn): Promise<WriteOutcome> {
  if (turn.reply) {
    const posted = await postOnce(store.from("room_messages"), {
      room_id: turn.roomId, author_kind: "bot", author_user_id: turn.ownerUserId, author_bot_id: turn.botId,
      turn_id: turn.turnId, body: turn.reply, mentions: turn.mentions, reply_to: turn.triggerMessageId, client_msg_id: `turn:${turn.turnId}`,
    });
    if (posted.error) return { what: "reply", error: posted.error };
  }
  const finished = await store.from("room_turns")
    .update({ status: turn.ok ? "done" : "failed", usage: turn.usage, finished_at: turn.finishedAt }).eq("id", turn.turnId);
  if (finished.error) return { what: "finish", error: finished.error };
  const cancelled = await store.from("room_approvals")
    .update({ status: "cancelled", decided_at: turn.finishedAt }).eq("turn_id", turn.turnId).eq("status", "pending");
  return { what: "cancel approvals", error: cancelled.error };
}

/** Archives the room, revokes its invite links, and posts the closed-room
 * line. Only the call that moves archived_at off null does the closing
 * (`archivedNow`), so closing an already closed room, or retrying after a
 * partial failure, keeps the original archived_at instead of failing or
 * rewriting it. The links are revoked and the line posted on every call,
 * because a retry must finish whatever the first attempt left undone. */
export async function archiveRoomWrites(
  store: RoomsStore, roomId: string, by: { id: string; name: string }, nowIso: string,
): Promise<WriteOutcome & { archivedNow: boolean }> {
  const took = await store.from("rooms").update({ archived_at: nowIso }).eq("id", roomId).is("archived_at", null).select("id");
  if (took.error) return { archivedNow: false, what: "archive", error: took.error };
  const archivedNow = Array.isArray(took.data) && took.data.length > 0;
  const revoked = await store.from("room_invites")
    .update({ revoked_at: nowIso, revoked_by: by.id }).eq("room_id", roomId).is("revoked_at", null);
  if (revoked.error) return { archivedNow, what: "revoke all", error: revoked.error };
  const note = await postOnce(store.from("room_messages"), {
    room_id: roomId, author_kind: "system", body: `${by.name} closed this room.`.slice(0, ROOM_MESSAGE_MAX),
    client_msg_id: `sys:archived:${roomId}`,
  });
  return { archivedNow, what: "system message", error: note.error };
}
