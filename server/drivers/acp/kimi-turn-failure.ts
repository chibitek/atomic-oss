// Kimi Code ends a turn its provider refused with a plain end_turn and no
// content, so Atomic could only say "ended the turn with no reply". The
// reason (a 403 for a plan without Kimi Code access, a 401, an overloaded
// model) is in the session's own log, written as the turn ends:
//
//   <root>/sessions/<workdir>/<sessionId>/logs/kimi-code.log
//   2026-11-22T12:10:22.928Z WARN  acp: turn ended with failed reason  error="{\"code\":\"provider.api_error\",\"message\":\"403 ...\",...}"
//
// (verified against kimi-code's logs of 2026-09-24 to 2026-11-22). The
// provider's message is reported as the turn's error, so the harness reads
// it like any other engine's refusal.
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readSync } from "node:fs";
import { join } from "node:path";

import { redactSecretsInText } from "../../redact.ts";

const FAILED_TURN = /^(\S+)\s+\w+\s+acp: turn ended with failed reason\s+error=("(?:[^"\\]|\\.)*")/;
const TAIL_BYTES = 256 * 1024;

function tail(path: string): string {
  const file = openSync(path, "r");
  try {
    const size = fstatSync(file).size;
    const buffer = Buffer.alloc(Math.min(size, TAIL_BYTES));
    readSync(file, buffer, 0, buffer.length, size - buffer.length);
    return buffer.toString("utf8");
  } finally {
    closeSync(file);
  }
}

/** The provider's message from the session's newest failed-turn record, when
 * that record is no older than `since` (epoch ms): an older one belongs to an
 * earlier turn of the same session. Never throws. */
export function kimiTurnFailure(dataRoot: string, sessionId: string, since: number): string | undefined {
  try {
    // the id becomes a path segment: nothing that could leave the sessions folder
    if (!/^[\w-]+$/.test(sessionId)) return undefined;
    const sessions = join(dataRoot, "sessions");
    const log = readdirSync(sessions).map((workdir) => join(sessions, workdir, sessionId, "logs", "kimi-code.log")).find((path) => existsSync(path));
    if (!log) return undefined;
    const lines = tail(log).split(/\r?\n/);
    for (let index = lines.length - 1; index >= 0; index--) {
      const record = FAILED_TURN.exec(lines[index]);
      if (!record) continue;
      if (!(Date.parse(record[1]) >= since)) return undefined;
      const error = JSON.parse(JSON.parse(record[2]) as string) as { message?: unknown };
      const message = typeof error.message === "string" ? error.message.trim() : "";
      return message ? redactSecretsInText(message).slice(0, 600) : undefined;
    }
  } catch {
    // an unreadable or reshaped log explains nothing: the generic line stands
  }
  return undefined;
}

/** The same, waiting briefly for a record Kimi has not flushed yet: it logs
 * the failure and answers end_turn in the same millisecond. */
export async function awaitKimiTurnFailure(dataRoot: string, sessionId: string, since: number, waitMs = 1_500): Promise<string | undefined> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const message = kimiTurnFailure(dataRoot, sessionId, since);
    if (message || Date.now() >= deadline) return message;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
