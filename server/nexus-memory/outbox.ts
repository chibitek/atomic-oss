// The durable queue every Nexus write goes through. A write is on disk before
// any network call, so a crash, a sleeping Mac or a lost connection never
// loses it; it is sent when Nexus can be reached and removed only after Nexus
// confirms it. File bytes are copied into the outbox at enqueue time, so a
// file a bot later edits or deletes is still sent exactly as it was.
//
// The queue is sent as two: the small writes on the interactive lane and the
// files on the bulk lane (lanes.ts), each oldest first, each stopping at its
// own first failure. A file that takes minutes, or that Nexus cannot take at
// all, never holds up the memory written after it.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { writeFileAtomic } from "../atomic.ts";
import { NEXUS_MAX_WAIT_MS } from "./backoff.ts";
import { describeNexusFailure, NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";
import { NEXUS_LANES, nexusLaneFor, type NexusLane } from "./lanes.ts";

export type OutboxTool = "memory_write" | "files_write";

export interface OutboxItem {
  id: string;
  /** Idempotency key: the same outcome or file is queued once. */
  key: string;
  tool: OutboxTool;
  args: Record<string, unknown>;
  /** files_write: the bytes live beside the item, sent as content_base64. */
  blob?: string;
  createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  lastError?: string;
  /** The Private Bot's write: sent signed with this computer's Private Bot
   * key (server/private-scope-key.ts), at send time, never stored. */
  private?: true;
}

export interface OutboxStatus {
  /** Everything still queued, files included. */
  pending: number;
  failed: number;
  lastSentAt: number | null;
  /** The last problem sending anything that is not a file. */
  lastError: string | null;
  nextAttemptAt: number | null;
  /** Files still queued, and the last problem uploading one. Reported apart
   * from `lastError`: a file that cannot be uploaded says nothing about
   * whether Nexus can be reached. */
  uploads: { waiting: number; lastError: string | null };
}

/** The lane a queued write is sent on. A queued file's bytes sit beside the
 * item, not in its arguments, so the tool name alone decides it. */
export function outboxLane(item: Pick<OutboxItem, "tool" | "args">): NexusLane {
  return nexusLaneFor(item.tool, item.args);
}

/** Retry after 5 s, 30 s, 2 min, 10 min, then every 30 min. While Nexus is
 * unreachable the wait never passes the shared breaker's cap (2 min), so a
 * queued write goes out soon after Nexus is back (see retryWaitFor). */
export const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000] as const;
export const MAX_ITEMS = 2_000;
export const MAX_BLOB_BYTES = 512 * 1024 * 1024;
const MAX_FAILED = 200;
/** The largest file one files_write can carry: 25 MiB, which is what Nexus
 * accepts inside one MCP request (chibitek/nexus src/http/mcp-body.ts,
 * MCP_INLINE_FILE_MAX_BYTES). Its /mcp body limit is that file as base64 plus
 * 1,000,000 bytes for the rest of the call, 35,952,536 bytes; a longer body
 * is answered HTTP 413 "Request too large", which is final (client.ts). This
 * is only the ceiling: the person's own media-size setting (1 to 25 MB, 10 MB
 * unless changed) and the 10 MB limit for documents still apply below it
 * (index.ts queueFile). A file this large needs longer than a small call to
 * send (call-time.ts). */
export const NEXUS_FILE_MAX_BYTES = 25 * 1024 * 1024;
/** A write Nexus has not rejected is tried this many times, then set aside in
 * `failed`, so one write Nexus can never take does not stay first in the
 * queue for ever. While Nexus is unreachable a write waits 5 s, 30 s, then
 * 2 minutes (NEXUS_MAX_WAIT_MS) between tries, so it is set aside no sooner
 * than 5 s + 30 s + 237 x 120 s = 7 h 54 min of Nexus being down with this
 * computer awake (a sleeping computer makes no tries). Any other failure
 * climbs to 30 minutes between tries, which is about 5 days. */
export const MAX_ATTEMPTS = 240;

export function backoffFor(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), BACKOFF_MS.length - 1)]!;
}

/** How long a write waits after a failed send. An outage (Nexus unreachable,
 * or the shared breaker refusing the call without contacting Nexus) follows
 * the breaker's cap; any other failure keeps the longer climb. */
export function retryWaitFor(attempts: number, error: unknown): number {
  const wait = backoffFor(attempts);
  return error instanceof NexusUnavailableError ? Math.min(wait, NEXUS_MAX_WAIT_MS) : wait;
}

export class NexusOutbox {
  private readonly itemsDir: string;
  private readonly blobsDir: string;
  private readonly failedDir: string;
  private readonly draining: Partial<Record<NexusLane, Promise<number>>> = {};
  private lastSentAt: number | null = null;
  /** The last problem per lane; a full outbox is reported with the small writes. */
  private readonly errors: Record<NexusLane, string | null> = { interactive: null, bulk: null };

  private readonly now: () => number;

  constructor(root: string, now: () => number = Date.now) {
    this.now = now;
    this.itemsDir = join(root, "items");
    this.blobsDir = join(root, "blobs");
    this.failedDir = join(root, "failed");
    for (const dir of [this.itemsDir, this.blobsDir, this.failedDir]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  private read(dir: string): OutboxItem[] {
    const out: OutboxItem[] = [];
    for (const name of readdirSync(dir)) {
      if (!name.endsWith(".json")) continue;
      try {
        out.push(JSON.parse(readFileSync(join(dir, name), "utf8")) as OutboxItem);
      } catch {
        // a torn write from a crash: the atomic rename means this is a stray tmp, skip it
      }
    }
    return out.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  }

  pending(): OutboxItem[] {
    return this.read(this.itemsDir);
  }

  failed(): OutboxItem[] {
    return this.read(this.failedDir);
  }

  private blobBytes(): number {
    let total = 0;
    for (const name of readdirSync(this.blobsDir)) {
      try {
        total += statSync(join(this.blobsDir, name)).size;
      } catch {
        // removed while counting
      }
    }
    return total;
  }

  /** Queue one write. Returns false when it was already queued or the
   * outbox is full (the oldest work is kept rather than silently dropped). */
  enqueue(input: { key: string; tool: OutboxTool; args: Record<string, unknown>; bytes?: Buffer; private?: boolean }): boolean {
    const pending = this.pending();
    if (pending.some((item) => item.key === input.key)) return false;
    if (pending.length >= MAX_ITEMS) {
      this.errors.interactive = "The Nexus outbox is full; new items wait until it drains.";
      return false;
    }
    if (input.bytes && this.blobBytes() + input.bytes.length > MAX_BLOB_BYTES) {
      this.errors.bulk = "The Nexus outbox has no room for more files until it drains.";
      return false;
    }
    // Strictly after every queued item, so two writes in the same millisecond still send in the order they were made.
    const createdAt = pending.reduce((latest, item) => Math.max(latest, item.createdAt + 1), this.now());
    const id = `${createdAt.toString(36).padStart(9, "0")}-${randomUUID()}`;
    let blob: string | undefined;
    if (input.bytes) {
      blob = `${id}.bin`;
      writeFileSync(join(this.blobsDir, blob), input.bytes, { mode: 0o600 });
    }
    const item: OutboxItem = {
      id,
      key: input.key,
      tool: input.tool,
      args: input.args,
      ...(blob ? { blob } : {}),
      ...(input.private ? { private: true as const } : {}),
      createdAt,
      attempts: 0,
      nextAttemptAt: this.now(),
    };
    writeFileAtomic(join(this.itemsDir, `${id}.json`), JSON.stringify(item), { mode: 0o600 });
    return true;
  }

  private remove(item: OutboxItem): void {
    rmSync(join(this.itemsDir, `${item.id}.json`), { force: true });
    if (item.blob) rmSync(join(this.blobsDir, item.blob), { force: true });
  }

  /** Stop retrying a write that reached MAX_ATTEMPTS; `failed` keeps why. */
  private setAside(item: OutboxItem, lastFailure: string): void {
    const message = `Not saved to Nexus after ${item.attempts} tries: ${lastFailure}`;
    this.moveToFailed(item, message);
    this.errors[outboxLane(item)] = message;
  }

  private moveToFailed(item: OutboxItem, error: string): void {
    const failed = { ...item, lastError: error };
    delete failed.blob;
    delete (failed.args as { content_base64?: unknown }).content_base64;
    writeFileAtomic(join(this.failedDir, `${item.id}.json`), JSON.stringify(failed), { mode: 0o600 });
    this.remove(item);
    const all = this.failed();
    for (const old of all.slice(0, Math.max(0, all.length - MAX_FAILED))) rmSync(join(this.failedDir, `${old.id}.json`), { force: true });
  }

  /** Send every due item, oldest first. Stops at the first sign Nexus is
   * unreachable (the rest would fail the same way) and schedules a retry; a
   * write that has failed MAX_ATTEMPTS times is set aside instead.
   * Concurrent calls share one drain. Returns how many were sent. */
  /** `signed` sends the Private Bot's items (with its proof); every other
   * item goes through `client`. Both lanes are sent, side by side; this
   * resolves when both are done. */
  async drain(client: NexusToolClient, signed: NexusToolClient = client): Promise<number> {
    const sent = await Promise.all(NEXUS_LANES.map((lane) => this.drainLane(lane, client, signed)));
    return sent.reduce((total, count) => total + count, 0);
  }

  /** Send one lane's due items, oldest first. Concurrent calls for the same
   * lane share one drain; the other lane is not waited for. */
  drainLane(lane: NexusLane, client: NexusToolClient, signed: NexusToolClient = client): Promise<number> {
    this.draining[lane] ??= this.drainOnce(lane, client, signed).finally(() => {
      delete this.draining[lane];
    });
    return this.draining[lane];
  }

  /** True while this lane's items are being sent. */
  sending(lane: NexusLane): boolean {
    return this.draining[lane] !== undefined;
  }

  private async drainOnce(lane: NexusLane, client: NexusToolClient, signed: NexusToolClient): Promise<number> {
    let sent = 0;
    for (const item of this.pending()) {
      if (outboxLane(item) !== lane || item.nextAttemptAt > this.now()) continue;
      const args = { ...item.args };
      if (item.blob) {
        const path = join(this.blobsDir, item.blob);
        if (!existsSync(path)) {
          this.moveToFailed(item, "file bytes missing from the outbox");
          continue;
        }
        args.content_base64 = readFileSync(path).toString("base64");
      }
      try {
        await (item.private ? signed : client).call(item.tool, args);
        this.remove(item);
        sent += 1;
        this.lastSentAt = this.now();
        this.errors[lane] = null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof NexusRejectedError) {
          this.moveToFailed(item, message);
          this.errors[lane] = message;
          continue;
        }
        const attempts = item.attempts + 1;
        if (attempts >= MAX_ATTEMPTS) {
          // Its last try. A write that was already past the bound when this
          // build first saw it gets one too: what failed it before (a call
          // cut off at 20 s) may be gone. The writes behind it get theirs in
          // this same drain.
          this.setAside({ ...item, attempts }, error instanceof NexusUnavailableError ? describeNexusFailure(error) : message);
          continue;
        }
        const next: OutboxItem = { ...item, attempts, nextAttemptAt: this.now() + retryWaitFor(attempts, error), lastError: message };
        writeFileAtomic(join(this.itemsDir, `${item.id}.json`), JSON.stringify(next), { mode: 0o600 });
        this.errors[lane] = error instanceof NexusUnavailableError ? describeNexusFailure(error) : message;
        break;
      }
    }
    return sent;
  }

  /** When the next retry is due, for the scheduler: of everything queued, or
   * of one lane's items. */
  nextDueAt(lane?: NexusLane): number | null {
    const items = this.pending().filter((item) => lane === undefined || outboxLane(item) === lane);
    return items.length ? Math.min(...items.map((item) => item.nextAttemptAt)) : null;
  }

  status(): OutboxStatus {
    const pending = this.pending();
    return {
      pending: pending.length,
      failed: this.failed().length,
      lastSentAt: this.lastSentAt,
      lastError: this.errors.interactive,
      nextAttemptAt: pending.length ? Math.min(...pending.map((item) => item.nextAttemptAt)) : null,
      uploads: { waiting: pending.filter((item) => outboxLane(item) === "bulk").length, lastError: this.errors.bulk },
    };
  }
}
