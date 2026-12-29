// Reading the person's own PAW files for a sync, without stopping the server.
//
// The sync runs every minute. It used to read every personal file and run the
// secret patterns over all of them in one synchronous go: 146 MB and about
// 2.5 seconds on a real folder (measured 2026-12-25), during which the server
// answered nobody and computer calls were refused. Two rules now:
//   - a verdict is kept until the file changes, so an unchanged file is not
//     scanned again;
//   - the loop gives the event loop a turn every few milliseconds.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";

import { looksLikeSecret } from "./change-requests.ts";
import { isPersonalSyncPath } from "./personal-paths.ts";
import { isRepoOrBuildPath, MAX_NEXUS_FILE_BYTES, utf8Bytes, type HeldBack } from "./sync-held.ts";
import { listFiles } from "./workspace.ts";

/** Longest the scan works before letting other requests run. */
const SLICE_MS = 8;

interface Verdict {
  /** Size, times and inode when the file was read. */
  stamp: string;
  sha256: string;
  /** False for text that looks like a secret, or a binary file: never synced. */
  syncable: boolean;
}

/** What the last scan decided about each path. Keep one per PAW folder. */
export type PersonalScanCache = Map<string, Verdict>;

export interface PersonalFiles {
  /** Checksum of every syncable file, held-back ones included. */
  have: Record<string, string>;
  /** Text of the files that sync. Held-back files are left out. */
  bodies: Record<string, string>;
  held: HeldBack;
}

/** The person's own files to sync: me/ without me/personal/, plus their bot
 * folders (developer/, handoffs/, chief-of-staff/, ...), without anything
 * that looks like a secret. Conflict copies sync on, as me/ copies did. */
export async function scanPersonalFiles(root: string, cache: PersonalScanCache = new Map()): Promise<PersonalFiles> {
  const result: PersonalFiles = { have: {}, bodies: {}, held: { oversize: [], excluded: [] } };
  const seen: PersonalScanCache = new Map();
  let sliceStart = performance.now();
  for (const path of listFiles(root)) {
    if (!isPersonalSyncPath(path)) continue;
    if (performance.now() - sliceStart > SLICE_MS) {
      await nextTurn();
      sliceStart = performance.now();
    }
    const file = join(root, ...path.split("/"));
    let body: string | undefined;
    let verdict = cache.get(path);
    let excluded: boolean;
    let oversize: boolean;
    try {
      const info = await stat(file);
      const stamp = `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`;
      excluded = isRepoOrBuildPath(root, path);
      oversize = info.size > MAX_NEXUS_FILE_BYTES;
      // A held-back file is never sent, so its stamp is enough. A file that
      // can be sent is always read, and its verdict belongs to that exact text.
      if (!(verdict?.stamp === stamp && (excluded || oversize))) {
        body = await readFile(file, "utf8");
        const sha256 = createHash("sha256").update(body, "utf8").digest("hex");
        verdict = { stamp, sha256, syncable: verdict?.sha256 === sha256 ? verdict.syncable : !body.includes("\0") && !looksLikeSecret(body) };
      }
    } catch {
      continue; // unreadable or just removed: skipped this time
    }
    seen.set(path, verdict!);
    if (!verdict!.syncable) continue;
    result.have[path] = verdict!.sha256;
    if (excluded) result.held.excluded.push(path);
    else if (oversize || utf8Bytes(body!) > MAX_NEXUS_FILE_BYTES) result.held.oversize.push(path);
    else result.bodies[path] = body!;
  }
  cache.clear();
  for (const [path, verdict] of seen) cache.set(path, verdict);
  return result;
}
