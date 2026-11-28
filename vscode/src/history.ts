// Which Atomic threads are editor conversations, and the "Chats" list built
// from them. Pure, so the webview bundle and the tests can use it.

import { botStatus, type Bot, type BotStatus } from "./atomic";

/** A thread this extension started, remembered with the workspace it came from. */
export interface EditorChatRecord {
  botId: string;
  threadId: string;
  /** Workspace folder (or .code-workspace file) path; absent for an empty window. */
  folder?: string;
  title?: string;
  createdAt: number;
}

export interface HistoryEntry {
  botId: string;
  botName: string;
  threadId: string;
  title: string;
  createdAt: number;
  status: BotStatus;
  folder?: string;
}

export type HistoryScope = "workspace" | "all";

export const MAX_RECORDS = 500;

/** The labels Atomic stamps on messages from connected editors (server/editor-connect.ts). */
export const EDITOR_SENDERS = ["VS Code", "Cursor", "Windsurf", "Antigravity", "OpenCode"];

/** Whether a message's sender (`sender` or `from`) is a connected code editor. */
export function isEditorSender(message: { sender?: unknown; from?: unknown }): boolean {
  for (const who of [message.sender, message.from]) {
    const name = typeof who === "string" ? who : who && typeof who === "object" ? (who as { name?: unknown }).name : undefined;
    if (typeof name === "string" && EDITOR_SENDERS.some((label) => name.trim().toLowerCase() === label.toLowerCase())) return true;
  }
  return false;
}

/** Newest first, one record per thread; a repeat keeps the first folder and createdAt. */
export function rememberChat(records: readonly EditorChatRecord[], record: EditorChatRecord, max = MAX_RECORDS): EditorChatRecord[] {
  const existing = records.find((entry) => entry.threadId === record.threadId);
  const merged: EditorChatRecord = existing
    ? { ...existing, botId: record.botId, title: record.title ?? existing.title, folder: existing.folder ?? record.folder }
    : record;
  return [merged, ...records.filter((entry) => entry.threadId !== record.threadId)].slice(0, max);
}

export function toTime(value: unknown): number {
  const time = typeof value === "number" ? value : Date.parse(String(value ?? ""));
  return Number.isFinite(time) ? time : 0;
}

/**
 * Joins the remembered editor threads with the live team, newest first.
 * Threads the team no longer lists (deleted, or their bot removed) are
 * hidden, not forgotten: list_bots may not list every old thread.
 */
export function historyEntries(
  records: readonly EditorChatRecord[],
  bots: readonly Bot[],
  options: { scope: HistoryScope; folder?: string },
): HistoryEntry[] {
  const byId = new Map(bots.map((bot) => [bot.id, bot]));
  const entries: HistoryEntry[] = [];
  for (const record of records) {
    const bot = byId.get(record.botId);
    const thread = bot?.tasks.find((task) => task.taskId === record.threadId);
    if (!bot || !thread) continue;
    if (options.scope === "workspace" && (record.folder ?? "") !== (options.folder ?? "")) continue;
    entries.push({
      botId: bot.id,
      botName: bot.name,
      threadId: record.threadId,
      title: thread.title?.trim() || record.title?.trim() || "Untitled chat",
      createdAt: toTime(thread.createdAt) || record.createdAt,
      status: botStatus({ busy: Boolean(thread.busy), activity: thread.activity }),
      ...(record.folder ? { folder: record.folder } : {}),
    });
  }
  entries.sort((a, b) => b.createdAt - a.createdAt);
  return entries;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Compact age like Codex's list: "now", "5m", "3h", "2d", then a date. */
export function relativeTime(time: number, now: number): string {
  if (!time) return "";
  const seconds = Math.max(0, Math.round((now - time) / 1_000));
  if (seconds < 60) return "now";
  if (seconds < 3_600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3_600)}h`;
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d`;
  const date = new Date(time);
  const label = `${MONTHS[date.getMonth()]} ${date.getDate()}`;
  return date.getFullYear() === new Date(now).getFullYear() ? label : `${label}, ${date.getFullYear()}`;
}
