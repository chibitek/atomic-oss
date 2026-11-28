// Opt-in conversation history for the Hermes import. Each profile keeps its
// sessions in state.db. Only sessions a person typed into (not cron runs or
// subagents) from the last 90 days are read; each becomes one archived
// thread. The store is opened read-only through its own allowlist, and the
// normal import never opens it.
import type { DatabaseSync } from "node:sqlite";

import { DEFAULT_PROFILE_ID, HERMES_PERSON_CHANNELS } from "./hermes.ts";
import {
  historyCleaner,
  localDay,
  MAX_THREAD_MESSAGES,
  withReadOnlyStore,
  type BotHistoryPlan,
  type HistoryPlanContext,
  type HistorySource,
  type PlannedMessage,
  type PlannedThread,
} from "./history.ts";
import { scanText } from "./secrets.ts";
import { createSourceReader, type ReaderFs } from "./source-reader.ts";

const SLUG = "[A-Za-z0-9][A-Za-z0-9._-]*";

export const HERMES_HISTORY_ALLOWLIST = {
  files: [new RegExp(`^(?:profiles/${SLUG}/)?state\\.db(?:-wal)?$`)],
  dirs: [],
};

export const HERMES_HISTORY_DAYS = 90;
export const HERMES_HISTORY_PROJECT = "Hermes history";

const storePath = (sourceId: string) => (sourceId === DEFAULT_PROFILE_ID ? "state.db" : `profiles/${sourceId}/state.db`);
const hermesHistoryReader = (root: string, fs?: ReaderFs) => createSourceReader(root, HERMES_HISTORY_ALLOWLIST, fs);

export interface HermesSession {
  id: string;
  source: string;
  title: string;
  startedAt: number;
  messages: Array<{ id: number; role: "user" | "assistant"; text: string; at: number }>;
}

const columns = (db: DatabaseSync, table: string) =>
  new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((row) => row.name));

/** Message content as plain text: a string, or the text parts of a list. */
function contentText(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  if (!text.startsWith("[")) return text;
  try {
    const parts: unknown = JSON.parse(text);
    if (!Array.isArray(parts)) return text;
    return parts
      .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
      .filter(Boolean)
      .join("\n\n");
  } catch {
    return text;
  }
}

/** Person sessions active since `since` (ms), oldest first, with their live
 * user and assistant messages in display order. Compacted, inactive and
 * summary rows are left out. */
export function readHermesSessions(db: DatabaseSync, since: number): HermesSession[] {
  const sessionCols = columns(db, "sessions");
  const messageCols = columns(db, "messages");
  const activity = ["last_activity_at", "ended_at", "started_at"].filter((name) => sessionCols.has(name));
  const lastAt = activity.length > 1 ? `COALESCE(${activity.join(", ")})` : "started_at";
  const channels = HERMES_PERSON_CHANNELS.map(() => "?").join(", ");
  const sessions = db.prepare(
    `SELECT id, source, ${sessionCols.has("title") ? "title" : "NULL AS title"} AS title, started_at FROM sessions
     WHERE source IN (${channels}) ${sessionCols.has("hidden") ? "AND COALESCE(hidden, 0) = 0" : ""} AND ${lastAt} >= ?
     ORDER BY started_at, id`,
  ).all(...HERMES_PERSON_CHANNELS, since / 1000) as Array<{ id: string; source: string; title: unknown; started_at: number }>;
  const filters = [
    messageCols.has("active") ? "AND active = 1" : "",
    messageCols.has("compacted") ? "AND compacted = 0" : "",
    messageCols.has("_compressed_summary") ? "AND _compressed_summary = 0" : "",
  ].join(" ");
  const order = messageCols.has("display_order") ? "display_order IS NULL, display_order, timestamp, id" : "timestamp, id";
  const read = db.prepare(
    `SELECT id, role, content, timestamp FROM messages WHERE session_id = ? AND role IN ('user', 'assistant') ${filters} ORDER BY ${order}`,
  );
  return sessions.map((session) => ({
    id: String(session.id),
    source: session.source,
    title: typeof session.title === "string" ? session.title : "",
    startedAt: session.started_at * 1000,
    messages: (read.all(session.id) as Array<{ id: number; role: string; content: unknown; timestamp: number }>)
      .map((row) => ({ id: row.id, role: row.role as "user" | "assistant", text: contentText(row.content).trim(), at: Math.round(row.timestamp * 1000) }))
      .filter((message) => message.text),
  })).filter((session) => session.messages.length);
}

const oneLine = (value: string, max: number) => {
  const text = value.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

export function planHermesHistory(sourceId: string, sessions: readonly HermesSession[], ctx: Pick<HistoryPlanContext, "referencer" | "timeZone" | "maxThreadMessages">): BotHistoryPlan {
  const max = ctx.maxThreadMessages ?? MAX_THREAD_MESSAGES;
  const cleaner = historyCleaner(ctx.referencer);
  const threads: PlannedThread[] = [];
  for (const session of sessions) {
    const messages: PlannedMessage[] = session.messages.map((message) => ({
      id: `hermes-${message.id}`,
      role: message.role === "user" ? "user" : "bot",
      at: message.at,
      body: cleaner.clean(message.text),
      files: [],
    }));
    const firstAsk = session.messages.find((message) => message.role === "user")?.text ?? "";
    const named = [session.title, firstAsk].map((value) => oneLine(value, 60)).find((value) => value && !scanText(value).length);
    const base = `${localDay(session.startedAt, ctx.timeZone)}: ${named ?? "Hermes session"}`;
    const parts = Math.ceil(messages.length / max);
    for (let part = 0; part < parts; part++) {
      threads.push({
        key: `session:${session.id}:${part}`,
        title: (parts > 1 ? `${base} (part ${part + 1})` : base).slice(0, 80),
        messages: messages.slice(part * max, (part + 1) * max),
      });
    }
  }
  return {
    sourceId,
    threads,
    messages: threads.reduce((sum, thread) => sum + thread.messages.length, 0),
    files: [],
    secretRefs: cleaner.secretRefs,
    hidden: cleaner.hidden(),
  };
}

export const HERMES_HISTORY: HistorySource = {
  project: HERMES_HISTORY_PROJECT,
  receiptPrefix: "hermes:",
  available: (root, sourceId, fs) => hermesHistoryReader(root, fs).stat(storePath(sourceId)) !== null,
  plan(root, sourceId, ctx) {
    const since = ctx.since ?? Date.now() - HERMES_HISTORY_DAYS * 24 * 60 * 60 * 1000;
    const read = withReadOnlyStore(hermesHistoryReader(root, ctx.fs), storePath(sourceId), (db) => readHermesSessions(db, since));
    if (!read.ok) return { plan: null, unreadable: read.reason === "unreadable" };
    return { plan: planHermesHistory(sourceId, read.value, ctx), unreadable: false };
  },
  reader: hermesHistoryReader,
};
