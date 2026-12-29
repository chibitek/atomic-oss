// Sending the person's PAW files to Nexus (paw_push) in batches that Nexus
// answers in time.
//
// Nexus saves the files of one push one after another, about a second each
// (measured 2026-12-23: batches of 120 files took 120 to 150 s), and a Nexus
// call gets 20 seconds (nexus-memory/call-time.ts). A batch of 200 files or
// 2.5 MB therefore never answered in time: Atomic gave up, counted Nexus as
// failing for every other call, and sent the same batch again a minute later.
// So a batch is at most PUSH_BATCH files and PUSH_BYTE_BUDGET bytes of JSON:
// about 10 s of saving plus 8.4 s of upload at 1 Mbit/s. Each answered batch
// is checkpointed, so a large first sync moves forward batch by batch. If
// Nexus still answers Payload Too Large, a batch of several files is halved
// and each half is sent again; batches already saved stay saved.
import type { PawNexusClient } from "./nexus-sync.ts";

export const PUSH_BATCH = 10;
/** One batch's JSON: 1 MiB, which uploads in about 8.4 s at 1 Mbit/s. A single larger file still goes, alone. */
export const PUSH_BYTE_BUDGET = 1024 * 1024;

const requestBytes = (files: readonly unknown[]) => Buffer.byteLength(JSON.stringify({ files }), "utf8");

/** Cuts pushes into batches of at most maxFiles files and maxBytes bytes of JSON. */
export function batchPushes<T>(pushes: readonly T[], maxFiles = PUSH_BATCH, maxBytes = PUSH_BYTE_BUDGET): T[][] {
  const batches: T[][] = [];
  let current: T[] = [];
  let size = requestBytes([]);
  for (const item of pushes) {
    const itemSize = Buffer.byteLength(JSON.stringify(item), "utf8");
    const added = itemSize + (current.length ? 1 : 0);
    if (current.length && (current.length >= maxFiles || size + added > maxBytes)) {
      batches.push(current);
      current = [];
      size = requestBytes([]);
    }
    size += itemSize + (current.length ? 1 : 0);
    current.push(item);
  }
  if (current.length) batches.push(current);
  return batches;
}

export function isPayloadTooLarge(value: unknown): boolean {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  return /payload too large|request body must not exceed|\b413\b/i.test(text);
}

export type Push = Record<string, unknown> & { path: string };

/** Sends one batch, halving it on Payload Too Large. `saved` runs after each
 * batch Nexus accepted. A single file Nexus still calls too large is
 * reported through `tooLarge` instead of failing the sync. */
export async function pushWithSplit(
  client: PawNexusClient,
  batch: Push[],
  saved: (answer: Record<string, unknown>) => void,
  tooLarge: (path: string) => void,
): Promise<void> {
  let answer: Record<string, unknown>;
  try {
    answer = await client.call("paw_push", { files: batch });
  } catch (error) {
    if (!isPayloadTooLarge(error)) throw error;
    answer = { success: false, error: (error as Error).message, tooLarge: true };
  }
  if (answer.success !== true) {
    const reason = String(answer.error ?? "Nexus refused the PAW push");
    if (answer.tooLarge === true || isPayloadTooLarge(reason)) {
      if (batch.length === 1) {
        tooLarge(batch[0]!.path);
        return;
      }
      const middle = Math.ceil(batch.length / 2);
      await pushWithSplit(client, batch.slice(0, middle), saved, tooLarge);
      await pushWithSplit(client, batch.slice(middle), saved, tooLarge);
      return;
    }
    throw new Error(reason);
  }
  saved(answer);
}
