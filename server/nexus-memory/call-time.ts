// How long one Nexus call may take.
//
// Every call gets 20 seconds for Nexus to answer. A call that carries a file
// (files_write: the file travels as base64 in content_base64) first has to get
// that file up the person's connection, so it gets the time the upload takes
// on a slow line on top. The 8.7 MB image queued on Dec 21, 2026 is 11.6 MB as
// base64; with 20 seconds for everything it ran out of time on every try,
// however healthy Nexus was.

/** What every call gets: the time for Nexus to answer once it has the request. */
export const NEXUS_CALL_FLOOR_MS = 20_000;
/** The uplink an upload is assumed to have: 1 Mbit/s, which is 125,000 bytes a
 * second. Slow on purpose (a phone hotspot, hotel Wi-Fi); on a faster line the
 * call just finishes early. */
export const NEXUS_UPLOAD_BYTES_PER_SECOND = 125_000;
/** No call waits longer than this. The largest file Nexus takes (25 MiB,
 * outbox.ts NEXUS_FILE_MAX_BYTES) is 34,952,536 bytes of base64 and needs
 * 20 s + 279.7 s, so every file that can be queued fits under it. */
export const NEXUS_CALL_CEILING_MS = 5 * 60_000;

/** How long this call may take when the caller names no time of its own:
 * 20 seconds, plus the upload of the file it carries at 1 Mbit/s, and never
 * more than 5 minutes. A call without a file gets exactly 20 seconds. */
export function nexusCallTimeoutMs(args: Record<string, unknown>): number {
  // base64 is ASCII: one byte on the wire for each character.
  const carried = typeof args.content_base64 === "string" ? args.content_base64.length : 0;
  if (carried === 0) return NEXUS_CALL_FLOOR_MS;
  const uploadMs = Math.ceil((carried / NEXUS_UPLOAD_BYTES_PER_SECOND) * 1_000);
  return Math.min(NEXUS_CALL_FLOOR_MS + uploadMs, NEXUS_CALL_CEILING_MS);
}
