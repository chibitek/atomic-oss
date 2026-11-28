// The durable queue every Nexus write goes through. A write is on disk before
// any network call, so a crash, a sleeping Mac or a lost connection never
// loses it; it is sent when Nexus can be reached and removed only after Nexus
// confirms it. File bytes are copied into the outbox at enqueue time, so a
// file a bot later edits or deletes is still sent exactly as it was.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { writeFileAtomic } from "../atomic.ts";
import { NexusRejectedError, NexusUnavailableError, type NexusToolClient } from "./client.ts";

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
  pending: number;
  failed: number;
  lastSentAt: number | null;
  lastError: string | null;
  nextAttemptAt: number | null;
}

/** Retry after 5 s, 30 s, 2 min, 10 min, then every 30 min. */
export const BACKOFF_MS = [5_000, 30_000, 120_000, 600_000, 1_800_000] as const;
export const MAX_ITEMS = 2_000;
export const MAX_BLOB_BYTES = 512 * 1024 * 1024;
const MAX_FAILED = 200;

export function backoffFor(attempts: number): number {
  return BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), BACKOFF_MS.length - 1)]!;
}

export class NexusOutbox {
  private readonly itemsDir: string;
  private readonly blobsDir: string;
  private readonly failedDir: string;
  private draining: Promise<number> | null = null;
  private lastSentAt: number | null = null;
  private lastError: string | null = null;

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
      this.lastError = "The Nexus outbox is full; new items wait until it drains.";
      return false;
    }
    if (input.bytes && this.blobBytes() + input.bytes.length > MAX_BLOB_BYTES) {
      this.lastError = "The Nexus outbox has no room for more files until it drains.";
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
   * unreachable (the rest would fail the same way) and schedules a retry.
   * Concurrent calls share one drain. Returns how many were sent. */
  /** `signed` sends the Private Bot's items (with its proof); every other
   * item goes through `client`. */
  drain(client: NexusToolClient, signed: NexusToolClient = client): Promise<number> {
    this.draining ??= this.drainOnce(client, signed).finally(() => {
      this.draining = null;
    });
    return this.draining;
  }

  private async drainOnce(client: NexusToolClient, signed: NexusToolClient): Promise<number> {
    let sent = 0;
    for (const item of this.pending()) {
      if (item.nextAttemptAt > this.now()) continue;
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
        this.lastError = null;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (error instanceof NexusRejectedError) {
          this.moveToFailed(item, message);
          this.lastError = message;
          continue;
        }
        const attempts = item.attempts + 1;
        const next: OutboxItem = { ...item, attempts, nextAttemptAt: this.now() + backoffFor(attempts), lastError: message };
        writeFileAtomic(join(this.itemsDir, `${item.id}.json`), JSON.stringify(next), { mode: 0o600 });
        this.lastError = error instanceof NexusUnavailableError ? `Nexus is not reachable: ${message}` : message;
        break;
      }
    }
    return sent;
  }

  /** When the next retry is due, for the scheduler. */
  nextDueAt(): number | null {
    const items = this.pending();
    return items.length ? Math.min(...items.map((item) => item.nextAttemptAt)) : null;
  }

  status(): OutboxStatus {
    return {
      pending: this.pending().length,
      failed: this.failed().length,
      lastSentAt: this.lastSentAt,
      lastError: this.lastError,
      nextAttemptAt: this.nextDueAt(),
    };
  }
}
