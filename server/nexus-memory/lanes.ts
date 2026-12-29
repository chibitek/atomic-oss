// Which connection a Nexus call travels on.
//
// Atomic keeps two connections to Nexus, each with its own bridge process,
// its own wait after a failure and its own restarts (lane-clients.ts):
//
//   interactive  what a person or a bot is waiting for: memory search, list
//                and write, the read-back before a turn, About me, the relay,
//                the first-connect offer, opening one file's details.
//   bulk         anything that moves file bodies: files_write, and the PAW
//                push and pull.
//
// They are separate because they fail differently. On Dec 23, 2026 one 8.7 MB
// file (11.6 MB as base64) ended the single shared bridge on every try: the
// bridge reads at most 10 MiB in one line (lane-spec.ts), so it stopped, every
// other call on it failed with it, and the one shared wait then kept Atomic
// saying Nexus was not available while Nexus was healthy.
//
// This file is the only place a call is given its lane, so a new caller
// cannot put a transfer on the interactive lane by picking a client: every
// caller holds the same router and the tool name and arguments decide.

export type NexusLane = "interactive" | "bulk";
export const NEXUS_LANES: readonly NexusLane[] = ["interactive", "bulk"];

/** Tools that move file bodies, whatever one call happens to carry.
 * files_get is not here: it returns a file's details, a link that works for
 * ten minutes and at most the text of a small text document, never the bytes,
 * and a bot or the board is waiting for it. */
const BULK_TOOLS: ReadonlySet<string> = new Set(["files_write", "paw_push", "paw_pull"]);

/** A call that carries more text than this is a transfer whatever its tool is
 * called: 256 KiB, the size of the largest PAW file. Everything a person waits
 * for is far smaller (a memory is at most 24,000 characters). */
export const NEXUS_BULK_ARG_BYTES = 256 * 1024;

/** The text a call's arguments carry: the length of every string in them
 * (base64 is one byte a character). Counting stops soon after `stopAfter`, so
 * asking "is it more than X" never walks a large body twice. */
export function carriedBytes(args: unknown, stopAfter = Number.POSITIVE_INFINITY): number {
  let total = 0;
  const stack: unknown[] = [args];
  // ponytail: 100,000 values is far more than any Nexus call holds; it only bounds a malformed argument tree
  for (let seen = 0; stack.length > 0 && total <= stopAfter && seen < 100_000; seen += 1) {
    const value = stack.pop();
    if (typeof value === "string") total += value.length;
    else if (Array.isArray(value)) stack.push(...value);
    else if (value !== null && typeof value === "object") stack.push(...Object.values(value));
  }
  return total;
}

/** The lane one call belongs on, from its tool name and arguments alone. */
export function nexusLaneFor(tool: string, args: Record<string, unknown>): NexusLane {
  if (BULK_TOOLS.has(tool)) return "bulk";
  if (typeof args.content_base64 === "string" && args.content_base64.length > 0) return "bulk";
  return carriedBytes(args, NEXUS_BULK_ARG_BYTES) > NEXUS_BULK_ARG_BYTES ? "bulk" : "interactive";
}
