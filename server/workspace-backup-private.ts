// Company backups (electron/company-backups.mjs) leave the person's Private
// Bot out: its record, threads, messages, memory, folders and attachments.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The Private Bot's ids and thread ids in a data folder, from bots.json. */
export function privateBotIds(dataDir: string): { botIds: Set<string>; threadIds: Set<string> } {
  const botIds = new Set<string>();
  const threadIds = new Set<string>();
  const path = join(dataDir, "bots.json");
  if (!existsSync(path)) return { botIds, threadIds };
  let value: unknown;
  try { value = JSON.parse(readFileSync(path, "utf8")); } catch { return { botIds, threadIds }; }
  if (!Array.isArray(value)) return { botIds, threadIds };
  for (const bot of value) {
    if (!record(bot) || bot.personal !== true || typeof bot.id !== "string") continue;
    botIds.add(bot.id);
    if (typeof bot.threadId === "string") threadIds.add(bot.threadId);
    if (Array.isArray(bot.tasks)) for (const task of bot.tasks) if (record(task) && typeof task.threadId === "string") threadIds.add(task.threadId);
  }
  return { botIds, threadIds };
}

/** Whether a data-folder path belongs to the Private Bot: a folder or file
 * named after its id or one of its threads, anywhere below the top level
 * (workspaces/<id>, task-workspaces/<id>, events/<thread>.jsonl, ...). */
export function privateBotPath(path: string, ids: ReadonlySet<string>): boolean {
  if (ids.size === 0) return false;
  const parts = path.split("/");
  return parts.slice(1).some((part) => {
    const stem = part.split(".")[0] ?? part;
    return ids.has(part) || ids.has(stem);
  });
}

/** Remove the Private Bot's rows from a copy of the message database, and
 * return the attachment names its messages referenced. */
export function scrubPrivateMessages(dbPath: string, botIds: ReadonlySet<string>, threadIds: ReadonlySet<string>): Set<string> {
  const attachments = new Set<string>();
  if (!existsSync(dbPath) || (botIds.size === 0 && threadIds.size === 0)) return attachments;
  const db = new DatabaseSync(dbPath);
  try {
    const threads = [...threadIds];
    const bots = [...botIds];
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => String(row.name)));
    const marks = (count: number) => Array.from({ length: count }, () => "?").join(", ");
    if (threads.length && tables.has("messages")) {
      for (const row of db.prepare(`SELECT json FROM messages WHERE thread_id IN (${marks(threads.length)})`).all(...threads)) {
        for (const match of String(row.json).matchAll(/\/api\/attachments\/([A-Za-z0-9._-]{1,200})/g)) attachments.add(match[1]!);
      }
      db.prepare(`DELETE FROM messages WHERE thread_id IN (${marks(threads.length)})`).run(...threads);
    }
    if (threads.length && tables.has("thread_state")) db.prepare(`DELETE FROM thread_state WHERE thread_id IN (${marks(threads.length)})`).run(...threads);
    if (tables.has("chat_followups") && (threads.length || bots.length)) {
      db.prepare(`DELETE FROM chat_followups WHERE thread_id IN (${marks(threads.length || 1)}) OR owner_id IN (${marks(bots.length || 1)})`)
        .run(...(threads.length ? threads : [""]), ...(bots.length ? bots : [""]));
    }
    if (bots.length && tables.has("memory_files")) db.prepare(`DELETE FROM memory_files WHERE bot_id IN (${marks(bots.length)})`).run(...bots);
    db.exec("VACUUM");
  } finally { db.close(); }
  return attachments;
}
