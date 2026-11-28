// The harness side of per-turn proxy tokens on disk (reader: turn-token.ts).
// Each turn's token is written to DATA_DIR/<kind>-tokens/<digest>.token (0600)
// and the proxy is given the path, which stays the same across turns. The
// tokens are revoked when the turn ends, so a leftover file is clutter, not a
// secret; they are still never exported in a backup.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import { writeFileAtomic } from "./atomic.ts";
import { DATA_DIR } from "./config.ts";

export const TURN_TOKEN_KINDS = ["agents", "browser", "phone", "accounts", "computer"] as const;
export type TurnTokenKind = (typeof TURN_TOKEN_KINDS)[number];

const writtenByThread = new Map<string, Set<string>>();
const swept = new Set<string>();

/** `scope` separates tokens of one kind that carry different authority inside
 * the same thread (a computer token is bound to one Local VM target). */
export function turnTokenFile(kind: TurnTokenKind, botId: string, threadId: string, scope = "", dataDir: string = DATA_DIR): string {
  const digest = createHash("sha256").update(`${botId}\0${threadId}${scope ? `\0${scope}` : ""}`).digest("hex").slice(0, 24);
  return join(dataDir, `${kind}-tokens`, `${digest}.token`);
}

/** Writes this turn's token (0600) and returns the path the proxy reads. */
export function writeTurnTokenFile(kind: TurnTokenKind, botId: string, threadId: string, token: string, scope = "", dataDir: string = DATA_DIR): string {
  // Capabilities live in this process's memory, so before its first write
  // every file already on disk belongs to a turn that can no longer be live.
  if (!swept.has(dataDir)) sweepTurnTokenFiles(dataDir);
  const path = turnTokenFile(kind, botId, threadId, scope, dataDir);
  mkdirSync(join(dataDir, `${kind}-tokens`), { recursive: true, mode: 0o700 });
  writeFileAtomic(path, token, { mode: 0o600 });
  const written = writtenByThread.get(threadId) ?? new Set<string>();
  written.add(path);
  writtenByThread.set(threadId, written);
  return path;
}

export function writeAgentsTokenFile(botId: string, threadId: string, token: string, dataDir: string = DATA_DIR): string {
  return writeTurnTokenFile("agents", botId, threadId, token, "", dataDir);
}

/** The env pair a proxy is spawned with: the token, and the file to prefer. */
export function turnTokenEnv(kind: TurnTokenKind, tokenVar: string, botId: string, threadId: string, token: string): Record<string, string> {
  return { [tokenVar]: token, [`${tokenVar}_FILE`]: writeTurnTokenFile(kind, botId, threadId, token) };
}

/** A computer-control token with its file, keyed by the desktop it is for. */
export function controlTurnToken(botId: string, threadId: string, target: unknown, token: string, dataDir: string = DATA_DIR): { token: string; tokenFile: string } {
  return { token, tokenFile: writeTurnTokenFile("computer", botId, threadId, token, target ? JSON.stringify(target) : "", dataDir) };
}

/** Removes the token files written for a thread that no longer exists. */
export function forgetThreadTurnTokens(threadId: string): void {
  for (const path of writtenByThread.get(threadId) ?? []) rmSync(path, { force: true });
  writtenByThread.delete(threadId);
}

/** Removes every token file left by an earlier server process and returns how
 * many. Runs once per data directory, before this process writes its first
 * token. Only `*.token` and interrupted temp files are touched. */
export function sweepTurnTokenFiles(dataDir: string = DATA_DIR): number {
  swept.add(dataDir);
  let removed = 0;
  for (const kind of TURN_TOKEN_KINDS) {
    const dir = join(dataDir, `${kind}-tokens`);
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.token(?:\.[^/]*\.tmp)?$/.test(name)) continue;
      try {
        rmSync(join(dir, name), { force: true });
        removed += 1;
      } catch {
        // a file we cannot remove is retried at the next start
      }
    }
  }
  return removed;
}
