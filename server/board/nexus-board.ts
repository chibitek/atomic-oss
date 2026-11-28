// Read adapter for the Nexus "Board of Advisors" folder. Board entries carry
// no Nexus folder id: they join the folder through the `board` tag (or the
// `board:folder:<id>` tag), and each one names its path in a
// `board:path:<path>` tag, or in its title ("Board of Advisors/<path>").
// Entries live as Nexus files and as Nexus memories (the Chair mirrors
// decisions and updated personas as memories). Both are read; for each path
// the newest entry wins, so re-uploads and duplicate rosters collapse to one.
// Read-only: files_list, files_get and memory_search only.

import { boardPathNeedsText, buildBoardSnapshot, type BoardSnapshot } from "../../shared/board.ts";

export type BoardReadTool = "files_list" | "files_get" | "memory_search";

export interface BoardNexusReader {
  call(tool: BoardReadTool, args: Record<string, unknown>, timeoutMs?: number): Promise<Record<string, unknown>>;
}

export const BOARD_FOLDER_ID = "e2b1ab3a-ee14-48a9-976b-cf3a0a8064d4";
export const BOARD_TITLE_PREFIX = "Board of Advisors/";
const PATH_TAG = "board:path:";
const FOLDER_TAG = `board:folder:${BOARD_FOLDER_ID}`;
/** Titles that predate path tags. */
const TITLE_ALIASES: Record<string, string> = { "Board of Advisors: roster": "_board/roster.md" };
const SAFE_PATH = /^(?:seats\/[a-z0-9-]+\/[A-Za-z0-9_.-]+\.md|decisions\/[A-Za-z0-9_.-]+\.md|_board\/[A-Za-z0-9_.-]+\.md|[A-Za-z0-9_.-]+\.md)$/;

export interface BoardEntry {
  kind: "file" | "memory";
  id: string;
  path: string;
  createdAt: string;
  /** Memories carry their text inline; files are opened on demand. */
  text?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The board path for one Nexus row, or null when it is not a board entry. */
export function boardPathOf(row: Record<string, unknown>): string | null {
  const tags = Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string") : [];
  if (!tags.includes("board") && !tags.includes(FOLDER_TAG)) return null;
  const tagged = tags.find((t) => t.startsWith(PATH_TAG))?.slice(PATH_TAG.length);
  const title = typeof row.title === "string" ? row.title.trim() : "";
  const path = tagged ?? TITLE_ALIASES[title] ?? (title.startsWith(BOARD_TITLE_PREFIX) ? title.slice(BOARD_TITLE_PREFIX.length) : "");
  return SAFE_PATH.test(path) ? path : null;
}

function toEntry(kind: BoardEntry["kind"], row: unknown): BoardEntry | null {
  if (!isRecord(row) || typeof row.id !== "string") return null;
  const path = boardPathOf(row);
  if (!path) return null;
  const createdAt = typeof row.created_at === "string" ? row.created_at : "";
  const entry: BoardEntry = { kind, id: row.id, path, createdAt };
  if (kind === "memory" && typeof row.content === "string") entry.text = row.content;
  return entry;
}

/** Newest entry per path across files and memories. */
export function dedupeBoardEntries(entries: Array<BoardEntry | null>): BoardEntry[] {
  const byPath = new Map<string, BoardEntry>();
  for (const entry of entries) {
    if (!entry) continue;
    const prev = byPath.get(entry.path);
    if (!prev || Date.parse(entry.createdAt || "0") > Date.parse(prev.createdAt || "0")) byPath.set(entry.path, entry);
  }
  return [...byPath.values()];
}

export function boardEntriesFromFiles(body: Record<string, unknown>): Array<BoardEntry | null> {
  return (Array.isArray(body.files) ? body.files : []).map((row) => toEntry("file", row));
}

export function boardEntriesFromMemories(body: Record<string, unknown>): Array<BoardEntry | null> {
  const rows = Array.isArray(body.results) ? body.results : Array.isArray(body.memories) ? body.memories : [];
  return rows.map((row) => toEntry("memory", isRecord(row) && isRecord(row.memory) ? row.memory : row));
}

/** Read the folder and build the snapshot. Entries that fail to open count as missing. */
export async function readBoardFromNexus(client: BoardNexusReader, now: () => Date = () => new Date()): Promise<BoardSnapshot> {
  // Two tag queries keep each list well under Nexus's 100-row cap.
  const results = await Promise.allSettled([
    client.call("files_list", { query: "board:path", scope: "work", limit: 100 }),
    client.call("files_list", { query: "board:folder", scope: "work", limit: 100 }),
    client.call("memory_search", { query: "Board of Advisors", tags: ["board"], scope: "work", limit: 100 }),
  ]);
  if (results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;
  const ok = (i: number) => (results[i]!.status === "fulfilled" ? (results[i] as PromiseFulfilledResult<Record<string, unknown>>).value : {});
  const entries = dedupeBoardEntries([
    ...boardEntriesFromFiles(ok(0)),
    ...boardEntriesFromFiles(ok(1)),
    ...boardEntriesFromMemories(ok(2)),
  ]);
  const texts: Record<string, string> = {};
  const failed: string[] = [];
  await Promise.all(entries.map(async (entry) => {
    if (!boardPathNeedsText(entry.path)) {
      texts[entry.path] = entry.text ?? "";
      return;
    }
    if (entry.text) {
      texts[entry.path] = entry.text;
      return;
    }
    try {
      const body = entry.kind === "file" ? await client.call("files_get", { id: entry.id, include_text: true }) : {};
      const text = isRecord(body.file) && typeof body.file.text === "string" ? body.file.text : typeof body.text === "string" ? body.text : "";
      if (text) texts[entry.path] = text;
      else failed.push(entry.path);
    } catch {
      failed.push(entry.path);
    }
  }));
  const snapshot = buildBoardSnapshot(texts, now().toISOString());
  snapshot.missing = [...new Set([...snapshot.missing, ...failed])].sort();
  return snapshot;
}
