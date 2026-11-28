// Opt-in conversation history for the Grok Bot import. Each Grok Bot keeps
// one continuous transcript in its store.db. This module reads it through a
// separate allowlist (GROKBOT_HISTORY_ALLOWLIST), splits it into Atomic
// threads (one per Eastern day for the person's conversation, one per peer
// for bot-to-bot exchanges), copies the files it points at within the
// attachment quota, and imports each thread archived, as inert text, without
// starting a model turn. The normal import never calls into here.
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import {
  attachmentBytesAvailable,
  ATTACHMENTS_DIR,
  deleteAttachment,
  extensionForFileMime,
  extensionForMime,
  FILE_MAX_BYTES,
  IMAGE_MAX_BYTES,
  saveFile,
  saveImage,
} from "../attachments.ts";
import { redactSecretsInText } from "../redact.ts";
import type { Message } from "../store.ts";
import { existingBots, importIdentity, mergedBotOf, sourceRefFor, type BotLike } from "./apply.ts";
import type { ConversionResult } from "./convert.ts";
import { GROKBOT_HISTORY_ALLOWLIST } from "./grokbot.ts";
import { DEFAULT_RULES } from "./rules.ts";
import { createSecretReferencer, isSecretFinding, scanText, type SecretReference, type SecretReferencer } from "./secrets.ts";
import { createSourceReader, type ReaderFs, type SourceReader } from "./source-reader.ts";

/** The project every imported thread lands in, one per bot. */
export const HISTORY_PROJECT = "Grok Bot history";
/** Command receipt kind: one receipt per imported thread. */
export const HISTORY_RECEIPT_KIND = "grokbot-history";
/** A thread is loaded whole when opened, so a long stretch is split in parts. */
export const MAX_THREAD_MESSAGES = 2_000;
/** Room left in the attachment quota for the person's own uploads. */
export const HISTORY_QUOTA_MARGIN_BYTES = 50 * 1024 * 1024;
/** A transcript store bigger than this is not read. */
const MAX_STORE_BYTES = 2 * 1024 * 1024 * 1024;

// ── the attachment store and the other writes history needs ────────────

/** Atomic's attachment directory, as the history import uses it. */
export interface HistoryAttachmentStore {
  /** Bytes uploads may still add before the store is full. */
  availableBytes(): number;
  /** Whether a file saved under this upload id and extension is already there. */
  has(uploadId: string, extension: string): boolean;
  saveImage(bytes: Buffer, mime: string, uploadId: string): { path: string; mime: string };
  saveFile(bytes: Buffer, name: string, mime: string, uploadId: string): Promise<{ path: string; name: string }>;
  remove(path: string): void;
}

/** The real attachment directory, through the same save calls uploads use. */
export function historyAttachmentStore(): HistoryAttachmentStore {
  return {
    availableBytes: attachmentBytesAvailable,
    has(uploadId, extension) {
      try {
        return statSync(join(ATTACHMENTS_DIR, `${uploadId}${extension}`)).isFile();
      } catch {
        return false;
      }
    },
    saveImage: (bytes, mime, uploadId) => saveImage(bytes, mime, uploadId),
    saveFile: (bytes, name, mime, uploadId) =>
      saveFile((async function* () { yield bytes; })(), name, mime, { uploadId, expectedBytes: bytes.byteLength }),
    remove: deleteAttachment,
  };
}

export interface HistoryDeps {
  listProjects(botId: string): Array<{ id: string; name: string }>;
  createProject(botId: string, name: string): { id: string } | null;
  deleteProject(botId: string, projectId: string): unknown;
  /** A new, inactive thread in the project. */
  createThread(botId: string, title: string, projectId: string): { threadId: string } | null;
  threadExists(botId: string, threadId: string): boolean;
  /** The stored result of a history receipt, or null when none was recorded. */
  historyReceipt(key: string): string | null;
  /** Write the transcript and its receipt in one transaction. No model turn starts. */
  importHistoryThread(key: string, receipt: string, threadId: string, messages: Message[], activeLeafId: string | null): void;
  /** Archive the thread, which also persists it and tells connected clients. */
  archiveThread(botId: string, threadId: string): unknown;
  deleteThread(botId: string, threadId: string): unknown;
  attachments: HistoryAttachmentStore;
}

// ── reading a transcript ───────────────────────────────────────────────

export type HistoryEntry = Record<string, unknown>;
export type TranscriptRead = { ok: true; entries: HistoryEntry[] } | { ok: false; reason: "missing" | "unreadable" };

export const historyReader = (root: string, fs?: ReaderFs): SourceReader =>
  createSourceReader(root, GROKBOT_HISTORY_ALLOWLIST, fs);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const str = (value: unknown): string => (typeof value === "string" ? value : "");
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Whether a bot has a transcript store, without opening it. */
export const hasTranscript = (reader: SourceReader, sourceId: string) =>
  reader.stat(`agent-data/agents/${sourceId}/store.db`) !== null;

/** Every transcript entry, in the order Grok Bot wrote them (by seq; the
 * timestamps sometimes run backwards). The store is opened read-only and
 * immutable. When its write-ahead log still holds writes, a private copy is
 * read instead, so the backup is never modified. */
/** Run `read` against an allowlisted SQLite store without ever writing to
 * the backup: opened read-only and immutable, or, when its write-ahead log
 * still holds writes, a private copy of both files. */
export function withReadOnlyStore<T>(reader: SourceReader, path: string, read: (db: DatabaseSync) => T): { ok: true; value: T } | { ok: false; reason: "missing" | "unreadable" } {
  const store = reader.stat(path);
  if (!store) return { ok: false, reason: "missing" };
  let temp: string | null = null;
  let db: DatabaseSync | null = null;
  try {
    const wal = reader.stat(`${path}-wal`);
    if (wal && wal.size > 0) {
      temp = mkdtempSync(join(tmpdir(), "harness-history-"));
      writeFileSync(join(temp, "store.db"), reader.readBytes(path, { maxBytes: MAX_STORE_BYTES })!, { mode: 0o600 });
      writeFileSync(join(temp, "store.db-wal"), reader.readBytes(`${path}-wal`, { maxBytes: MAX_STORE_BYTES })!, { mode: 0o600 });
      db = new DatabaseSync(join(temp, "store.db"));
    } else {
      if (store.size > MAX_STORE_BYTES) return { ok: false, reason: "unreadable" };
      const url = pathToFileURL(store.absolute);
      url.searchParams.set("mode", "ro");
      url.searchParams.set("immutable", "1");
      db = new DatabaseSync(url, { readOnly: true });
    }
    return { ok: true, value: read(db) };
  } catch {
    return { ok: false, reason: "unreadable" };
  } finally {
    db?.close();
    if (temp) rmSync(temp, { recursive: true, force: true });
  }
}

export function readTranscript(reader: SourceReader, sourceId: string): TranscriptRead {
  const read = withReadOnlyStore(reader, `agent-data/agents/${sourceId}/store.db`, (db) => {
    const rows = db.prepare("SELECT entry FROM transcript_entries ORDER BY seq").all() as Array<{ entry: unknown }>;
    const entries: HistoryEntry[] = [];
    for (const row of rows) {
      const raw = typeof row.entry === "string" ? row.entry : row.entry instanceof Uint8Array ? Buffer.from(row.entry).toString("utf8") : "";
      try {
        const value: unknown = JSON.parse(raw);
        if (isRecord(value)) entries.push(value);
      } catch {
        // A damaged row is skipped; the rest of the transcript still reads.
      }
    }
    return entries;
  });
  return read.ok ? { ok: true, entries: read.value } : read;
}

// ── files a message points at ──────────────────────────────────────────

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
};
/** Extensions Atomic's attachment store accepts as documents or audio. */
export const HISTORY_FILE_TYPES: Readonly<Record<string, string>> = {
  txt: "text/plain", md: "text/markdown", csv: "text/csv", tsv: "text/tab-separated-values", json: "application/json",
  pdf: "application/pdf", rtf: "application/rtf", doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", flac: "audio/flac", ogg: "audio/ogg", opus: "audio/opus",
};

export interface HistoryFile {
  /** The backup's content-addressed name, `<sha256>.<ext>`, or `missing:<name>`. */
  key: string;
  name: string;
  bytes: number;
  /** Where it sits in the backup; null when the backup does not have it. */
  sourcePath: string | null;
  /** The type Atomic stores it as, or null when Atomic does not keep that type. */
  mime: string | null;
  image: boolean;
  /** The newest message that carries it, for the newest-first budget. */
  at: number;
}

const CONTENT_NAME = /^([0-9a-f]{64})\.([A-Za-z0-9]{1,16})$/;
const AGENT_IN_PATH = /\/agents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/attachments\/[^/]+$/;

/** Find a file a transcript names by its Grok Bot path or file:// URL. The
 * path is from Grok Bot's machine, so only its last part is trusted: the
 * content-addressed name, looked up in the named bot's attachments, then this
 * bot's attachments, then this bot's assets. */
export function locateFile(reader: SourceReader, ownerId: string, ref: string): { key: string; sourcePath: string | null; bytes: number } | null {
  let path = ref.trim();
  if (path.startsWith("file://")) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      return null;
    }
  }
  const base = path.split("/").at(-1) ?? "";
  const match = CONTENT_NAME.exec(base);
  if (!match) return null;
  const key = `${match[1]}.${match[2]!.toLowerCase()}`;
  const named = AGENT_IN_PATH.exec(path)?.[1];
  const candidates = [
    ...(named && named !== ownerId ? [`agent-data/agents/${named}/attachments/${base}`] : []),
    `agent-data/agents/${ownerId}/attachments/${base}`,
    ...(IMAGE_TYPES[match[2]!.toLowerCase()] ? [`agent-data/agents/${ownerId}/assets/${base}`] : []),
  ];
  for (const candidate of candidates) {
    let found: ReturnType<SourceReader["stat"]> = null;
    try {
      found = reader.stat(candidate);
    } catch {
      // A symbolic link or a path outside the allowlist counts as absent.
    }
    if (found) return { key, sourcePath: candidate, bytes: found.size };
  }
  return { key, sourcePath: null, bytes: 0 };
}

/** The upload id a backup file is saved under: stable, so a re-run finds
 * the copy it made before instead of storing the file twice. */
export function uploadIdFor(key: string): string {
  const hex = createHash("sha256").update(`grokbot-history:${key}`).digest("hex");
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The extension Atomic's store gives this file, for the already-saved check. */
export const storedExtension = (file: HistoryFile): string | null =>
  file.mime ? (file.image ? extensionForMime(file.mime) : extensionForFileMime(file.mime, file.name)) : null;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// ── planning: entries to threads ───────────────────────────────────────

export interface PlannedMessage {
  /** Atomic message id, `grok-<entry id>`. */
  id: string;
  role: "bot" | "user";
  at: number;
  /** Text with credentials already replaced. */
  body: string;
  files: HistoryFile[];
  /** Grok Bot entry id this message replies to. */
  replyTo?: string;
  /** A user-role line another bot sent. */
  peer?: { sourceId: string; name: string };
  /** `by` is "user" or a Grok Bot id, mapped when rendered. */
  reactions?: Array<{ emoji: string; by: string }>;
}

export interface PlannedThread {
  /** Stable within the bot: `day:YYYY-MM-DD:<part>` or `peer:<uuid>:<part>`. */
  key: string;
  title: string;
  messages: PlannedMessage[];
}

export interface BotHistoryPlan {
  sourceId: string;
  threads: PlannedThread[];
  messages: number;
  /** Each file once, at its newest use. */
  files: HistoryFile[];
  /** Credentials replaced with `${ENV}` names in this bot's history. */
  secretRefs: SecretReference[];
  /** Messages hidden because a credential in them could not be replaced. */
  hidden: number;
}

export interface PlanContext {
  timeZone: string;
  referencer: SecretReferencer;
  /** Where a referenced file sits in the backup; null when the reference is not a backup file. */
  locate(ref: string): { key: string; sourcePath: string | null; bytes: number } | null;
  maxThreadMessages?: number;
}

const oneLine = (value: unknown, max = 300): string => {
  const text = str(value).replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};
const word = (value: unknown): string => str(value).replace(/[^\w -]/g, "").slice(0, 40).trim();

/** The calendar day of `at` in `timeZone`, as YYYY-MM-DD. */
export function localDay(at: number, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** An interactive Grok Bot card becomes one inert line: what was asked and
 * how it ended. Nothing in it can be answered again. */
export function cardLine(message: Record<string, unknown>, entry: HistoryEntry): string {
  const type = word(message.type) || "card";
  switch (type) {
    case "widget": {
      const widget = isRecord(message.widget) ? message.widget : {};
      const answer = oneLine(entry.respondedValue);
      const ending = answer ? ` Answer: ${answer}` : entry.widgetSkipped === true ? " (skipped)" : "";
      return `[Question: ${oneLine(widget.prompt) || "a choice"}]${ending}`;
    }
    case "auto-review-approval": {
      const approval = isRecord(message.approval) ? message.approval : {};
      const summary = oneLine(approval.summary);
      return `[Approval: ${word(approval.status) || "requested"}]${summary ? ` ${summary}` : ""}`;
    }
    case "local-tool-permission": {
      const ask = isRecord(message.ask) ? message.ask : {};
      const what = [oneLine(ask.action, 80), oneLine(ask.target, 200)].filter(Boolean).join(" ");
      return `[Permission: ${word(ask.status) || "requested"}]${what ? ` ${what}` : ""}`;
    }
    case "cursor-agent": {
      const title = oneLine(message.title, 200);
      return title ? `[Cursor agent: ${title}]` : "[Cursor agent]";
    }
    case "connector":
      return `[Connector: ${word(message.connector) || "an app"}${word(message.variant) ? `, ${word(message.variant)}` : ""}]`;
    case "secret-request": {
      const request = isRecord(message.secretRequest) ? message.secretRequest : {};
      const label = oneLine(request.label, 120);
      return label ? `[Secret requested: ${label}]` : "[Secret requested]";
    }
    case "bot-template-share": {
      const name = oneLine(message.name, 120);
      return name ? `[Shared a bot template: ${name}]` : "[Shared a bot template]";
    }
    default:
      return `[${type}]`;
  }
}

/** Message text with credentials replaced by `${ENV}` names; a message whose
 * credential cannot be replaced is hidden. Collects what it replaced. */
export function historyCleaner(referencer: SecretReferencer) {
  const secretRefs: SecretReference[] = [];
  let hidden = 0;
  const clean = (text: string): string => {
    if (!text) return text;
    const referenced = referencer.redact(text);
    for (const ref of referenced.refs) {
      if (!secretRefs.some((known) => known.envVar === ref.envVar && known.type === ref.type)) secretRefs.push(ref);
    }
    const out = redactSecretsInText(referenced.text);
    if (scanText(out).some(isSecretFinding)) {
      hidden++;
      return "[Message hidden: it held a credential that could not be replaced]";
    }
    return out;
  };
  return { clean, secretRefs, hidden: () => hidden };
}

/** Entry kinds that carry no conversation: skipped. */
const SKIPPED_KINDS = new Set(["spend-initiation", "feedback", "event"]);

export function planBotHistory(sourceId: string, entries: readonly HistoryEntry[], ctx: PlanContext): BotHistoryPlan {
  const max = ctx.maxThreadMessages ?? MAX_THREAD_MESSAGES;
  const cleaner = historyCleaner(ctx.referencer);
  const clean = cleaner.clean;
  const cleanName = (value: unknown, fallback: string) => {
    const name = oneLine(value, 120);
    return name && !scanText(name).length ? name : fallback;
  };

  const files = new Map<string, HistoryFile>();
  const fileFor = (ref: unknown, name: unknown, at: number): HistoryFile | null => {
    const where = typeof ref === "string" ? ctx.locate(ref) : null;
    const named = /\.([A-Za-z0-9]{1,16})$/.exec(str(name))?.[1];
    const extension = (where?.key.split(".").at(-1) ?? named ?? "").toLowerCase();
    const image = Boolean(IMAGE_TYPES[extension]);
    const display = cleanName(name, image ? `image.${extension || "png"}` : `file${extension ? `.${extension}` : ""}`);
    const key = where?.key ?? `missing:${display}`;
    const known = files.get(key);
    if (known) {
      known.at = Math.max(known.at, at);
      return { ...known, name: display };
    }
    const file: HistoryFile = {
      key,
      name: display,
      bytes: where?.bytes ?? 0,
      sourcePath: where?.sourcePath ?? null,
      mime: where?.sourcePath ? IMAGE_TYPES[extension] ?? HISTORY_FILE_TYPES[extension] ?? null : null,
      image,
      at,
    };
    files.set(key, file);
    return { ...file };
  };
  const imageFiles = (images: unknown, at: number): HistoryFile[] =>
    (Array.isArray(images) ? images : []).flatMap((image) => {
      const url = typeof image === "string" ? image : isRecord(image) ? image.url : undefined;
      const file = fileFor(url, isRecord(image) ? image.file_name : undefined, at);
      return file ? [file] : [];
    });
  const reactionsOf = (value: unknown) => {
    const list = (Array.isArray(value) ? value : []).flatMap((reaction) => {
      if (!isRecord(reaction)) return [];
      const emoji = str(reaction.emoji).trim();
      if (!emoji || emoji.length > 16) return [];
      const by = str(reaction.by);
      return [{ emoji, by: by === "me" || by === "user" || !by ? "user" : by }];
    });
    return list.length ? list : undefined;
  };

  // A person's upload is its own entry, linked to its message by batchId.
  const uploads = new Map<string, HistoryEntry[]>();
  const batchesWithMessage = new Set<string>();
  for (const entry of entries) {
    const batch = str(entry.batchId);
    if (!batch) continue;
    if (entry.kind === "user-attachment") uploads.set(batch, [...(uploads.get(batch) ?? []), entry]);
    else if (entry.kind === "message") batchesWithMessage.add(batch);
  }
  const uploadFiles = (batch: string, at: number) =>
    (uploads.get(batch) ?? []).flatMap((upload) => {
      const file = fileFor(upload.file_path, upload.file_name, at);
      return file ? [file] : [];
    });

  const buckets = new Map<string, PlannedMessage[]>();
  const peerNames = new Map<string, string>();
  const add = (bucket: string, message: PlannedMessage) => buckets.set(bucket, [...(buckets.get(bucket) ?? []), message]);
  const firstAt = entries.find((entry) => finite(entry.timestampMs))?.timestampMs as number | undefined;
  let lastAt = firstAt ?? 0;
  const day = (at: number) => `day:${localDay(at, ctx.timeZone)}`;

  for (const entry of entries) {
    const id = str(entry.id);
    const kind = str(entry.kind);
    if (!id || SKIPPED_KINDS.has(kind)) continue;
    const at = finite(entry.timestampMs) ? entry.timestampMs : lastAt;
    lastAt = at;
    const messageId = `grok-${id.replace(/[^\w-]/g, "_").slice(0, 120)}`;
    const replyTo = str(entry.replyTo) || undefined;
    const reactions = reactionsOf(entry.reactions);
    const extras = { ...(replyTo ? { replyTo } : {}), ...(reactions ? { reactions } : {}) };

    if (kind === "message") {
      if (entry.isStreaming === true) continue;
      const from = isRecord(entry.fromAgent) ? entry.fromAgent : null;
      const to = isRecord(entry.toAgent) ? entry.toAgent : null;
      const body = clean(str(entry.content));
      if (from && entry.role === "user" && str(from.id)) {
        const peer = str(from.id);
        const name = cleanName(from.name, "Another bot");
        peerNames.set(peer, name);
        add(`peer:${peer}`, { id: messageId, role: "user", at, body, files: imageFiles(entry.images, at), peer: { sourceId: peer, name }, ...extras });
      } else if (to && entry.role === "assistant" && str(to.id)) {
        const peer = str(to.id);
        peerNames.set(peer, cleanName(to.name, "Another bot"));
        add(`peer:${peer}`, { id: messageId, role: "bot", at, body, files: imageFiles(entry.images, at), ...extras });
      } else {
        const role = entry.role === "assistant" ? "bot" : "user";
        const batch = str(entry.batchId);
        add(day(at), { id: messageId, role, at, body, files: [...imageFiles(entry.images, at), ...(batch ? uploadFiles(batch, at) : [])], ...extras });
      }
    } else if (kind === "send-message") {
      const message = isRecord(entry.message) ? entry.message : {};
      const type = str(message.type);
      const reply = str(message.reply_to) || replyTo;
      const base = { id: messageId, role: "bot" as const, at, ...extras, ...(reply ? { replyTo: reply } : {}) };
      if (type === "text") {
        add(day(at), { ...base, body: clean(str(message.content)), files: imageFiles(message.images, at) });
      } else if (type === "attachment") {
        const file = fileFor(message.url, message.file_name, at);
        add(day(at), { ...base, body: "", files: file ? [file] : [] });
      } else {
        add(day(at), { ...base, body: clean(cardLine(message, entry)), files: [] });
      }
    } else if (kind === "user-attachment") {
      // An upload whose message is not in the transcript still shows, on its own.
      const batch = str(entry.batchId);
      if (batch && batchesWithMessage.has(batch)) continue;
      const file = fileFor(entry.file_path, entry.file_name, at);
      if (file) add(day(at), { id: messageId, role: "user", at, body: "", files: [file] });
    }
  }

  // Days in order, then one thread per peer by name; long ones in parts.
  const keys = [...buckets.keys()].sort((a, b) => {
    const [kindA, restA] = [a.slice(0, a.indexOf(":")), a.slice(a.indexOf(":") + 1)];
    const [kindB, restB] = [b.slice(0, b.indexOf(":")), b.slice(b.indexOf(":") + 1)];
    if (kindA !== kindB) return kindA === "day" ? -1 : 1;
    if (kindA === "day") return restA.localeCompare(restB);
    return (peerNames.get(restA) ?? "").localeCompare(peerNames.get(restB) ?? "") || restA.localeCompare(restB);
  });
  const threads: PlannedThread[] = [];
  for (const key of keys) {
    const messages = buckets.get(key)!;
    const rest = key.slice(key.indexOf(":") + 1);
    const base = key.startsWith("day:") ? `Grok Bot: ${rest}` : `Grok Bot: with ${peerNames.get(rest) ?? "another bot"}`;
    const parts = Math.ceil(messages.length / max);
    for (let part = 0; part < parts; part++) {
      threads.push({
        key: `${key}:${part + 1}`,
        title: (parts > 1 ? `${base} (part ${part + 1})` : base).slice(0, 80),
        messages: messages.slice(part * max, (part + 1) * max),
      });
    }
  }
  return {
    sourceId,
    threads,
    messages: threads.reduce((sum, thread) => sum + thread.messages.length, 0),
    files: [...files.values()],
    secretRefs: cleaner.secretRefs,
    hidden: cleaner.hidden(),
  };
}

// ── the file budget ────────────────────────────────────────────────────

export interface FileAllocation {
  copy: Set<string>;
  copyBytes: number;
  /** Over the per-file limit or past the budget. */
  tooLarge: Set<string>;
  /** A type Atomic does not store (a web page, a video, an archive). */
  unsupported: Set<string>;
  missing: Set<string>;
  skippedBytes: number;
}

export const defaultHistoryBudget = (availableBytes: number) => Math.max(0, availableBytes - HISTORY_QUOTA_MARGIN_BYTES);

/** Which files to copy: images first, then documents, newest first, until
 * the budget is spent. A file already in Atomic costs nothing. */
export function allocateFiles(input: readonly HistoryFile[], budget: number, stored: (file: HistoryFile) => boolean): FileAllocation {
  const unique = new Map<string, HistoryFile>();
  for (const file of input) {
    const known = unique.get(file.key);
    if (!known || file.at > known.at) unique.set(file.key, file);
  }
  const out: FileAllocation = { copy: new Set(), copyBytes: 0, tooLarge: new Set(), unsupported: new Set(), missing: new Set(), skippedBytes: 0 };
  const ordered = [...unique.values()].sort((a, b) => Number(b.image) - Number(a.image) || b.at - a.at || a.key.localeCompare(b.key));
  let left = budget;
  for (const file of ordered) {
    if (!file.sourcePath) {
      out.missing.add(file.key);
      continue;
    }
    if (!file.mime) {
      out.unsupported.add(file.key);
      out.skippedBytes += file.bytes;
      continue;
    }
    const limit = file.image ? IMAGE_MAX_BYTES : FILE_MAX_BYTES;
    if (file.bytes === 0 || file.bytes > limit) {
      out.tooLarge.add(file.key);
      out.skippedBytes += file.bytes;
      continue;
    }
    if (stored(file)) {
      out.copy.add(file.key);
      continue;
    }
    if (file.bytes > left) {
      out.tooLarge.add(file.key);
      out.skippedBytes += file.bytes;
      continue;
    }
    left -= file.bytes;
    out.copy.add(file.key);
    out.copyBytes += file.bytes;
  }
  return out;
}

// ── rendering a planned thread as Atomic messages ──────────────────────

export interface SavedHistoryFile {
  path: string;
  mime: string;
}

const escapeAttribute = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\t", "&#9;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;");
const escapeLinkText = (value: string) => value.replace(/[[\]\\]/g, "\\$&");

export function notImportedLine(file: HistoryFile): string {
  return file.sourcePath ? `[file not imported: ${file.name}, ${formatBytes(file.bytes)}]` : `[file not in the backup: ${file.name}]`;
}

/** The thread as stored messages: a parent chain in transcript order, the
 * last message as the active leaf. Copied files become the same attachment
 * tags and links the app writes itself; the rest become a plain line. */
export function renderThread(
  thread: PlannedThread,
  saved: ReadonlyMap<string, SavedHistoryFile>,
  peerBotId: (sourceId: string) => string | undefined,
): { messages: Message[]; activeLeafId: string | null } {
  const messages: Message[] = [];
  const idByEntry = new Map<string, string>();
  const used = new Set<string>();
  let parentId: string | null = null;
  for (const planned of thread.messages) {
    const lines = planned.body ? [planned.body] : [];
    const attachments: NonNullable<Message["attachments"]> = [];
    for (const file of planned.files) {
      const copy = saved.get(file.key);
      if (!copy) lines.push(notImportedLine(file));
      else if (planned.role === "user") {
        lines.push(`<attached-${file.image ? "image" : "file"} path="${escapeAttribute(copy.path)}" name="${escapeAttribute(file.name)}" />`);
      } else if (file.image) attachments.push({ kind: "image", path: copy.path, mime: copy.mime });
      else lines.push(`[${escapeLinkText(file.name)}](<${copy.path}>)`);
    }
    let text = lines.join("\n\n");
    if (!text && !attachments.length) continue;
    let peerAsk: Message["peerAsk"];
    if (planned.peer) {
      const botId = peerBotId(planned.peer.sourceId);
      if (botId) peerAsk = { botId, name: planned.peer.name };
      else text = `${planned.peer.name}:\n${text}`;
    }
    let id = planned.id;
    for (let n = 2; used.has(id); n++) id = `${planned.id}-${n}`;
    used.add(id);
    const entryId = planned.id.slice("grok-".length);
    if (!idByEntry.has(entryId)) idByEntry.set(entryId, id);
    const replyToId = planned.replyTo ? idByEntry.get(planned.replyTo.replace(/[^\w-]/g, "_")) : undefined;
    const reactions = planned.reactions?.flatMap((reaction) => {
      if (reaction.by === "user") return [reaction];
      const botId = peerBotId(reaction.by);
      return botId ? [{ emoji: reaction.emoji, by: botId }] : [];
    });
    messages.push({
      id,
      kind: "text",
      role: planned.role,
      text,
      ...(planned.role === "user" ? { origin: "import" as const } : {}),
      at: planned.at,
      parentId,
      ...(replyToId && replyToId !== id ? { replyToId } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(peerAsk ? { peerAsk } : {}),
      ...(reactions?.length ? { reactions } : {}),
    });
    parentId = id;
  }
  return { messages, activeLeafId: messages.at(-1)?.id ?? null };
}

// ── which Atomic bot gets each Grok Bot's history ──────────────────────

export interface HistoryTarget {
  sourceId: string;
  /** The package key the preview lists the bot under. */
  key: string;
  name: string;
  /** The Atomic bot, when the Grok Bot is in Atomic: imported now or before, or merged into Chibi. */
  botId?: string;
}

export function historyTargets(result: ConversionResult, bots: readonly BotLike[]): HistoryTarget[] {
  const identity = importIdentity(result);
  const existing = existingBots({ bots: () => [...bots] }, identity.packageId);
  return result.report.bots.map((bot) => {
    const found = existing.get(sourceRefFor(identity, bot.sourceId)) ?? mergedBotOf(bots, bot, identity);
    return { sourceId: bot.sourceId, key: bot.key, name: found?.name ?? bot.name, ...(found ? { botId: found.id } : {}) };
  });
}

interface ReceiptState {
  key: string;
  done: boolean;
}

/** A thread imported earlier and still there is done. One the person has
 * since deleted is imported again, under the next receipt key. */
function receiptFor(deps: Pick<HistoryDeps, "historyReceipt" | "threadExists">, source: HistorySource, sourceId: string, threadKey: string, botId: string | undefined): ReceiptState {
  const base = `${source.receiptPrefix}${sourceId}:${threadKey}`;
  for (let n = 0; ; n++) {
    const key = n ? `${base}#${n}` : base;
    const stored = deps.historyReceipt(key);
    if (stored === null) return { key, done: false };
    let receipt: { botId?: unknown; threadId?: unknown } = {};
    try {
      receipt = JSON.parse(stored) as typeof receipt;
    } catch {
      // An unreadable receipt proves nothing; try the next key.
    }
    if (botId && receipt.botId === botId && typeof receipt.threadId === "string" && deps.threadExists(botId, receipt.threadId)) {
      return { key, done: true };
    }
  }
}

// ── preview ────────────────────────────────────────────────────────────

export interface HistoryPreviewBot {
  key: string;
  name: string;
  threads: number;
  messages: number;
  alreadyImported: number;
  files: { copied: number; copiedBytes: number; skipped: number; skippedBytes: number };
  unreadable: boolean;
}

export interface HistoryPreview {
  /** False until the person asks for history: then only `available` is filled, from file listings. */
  requested: boolean;
  /** Bots in this backup that have a conversation store. */
  available: number;
  bots: HistoryPreviewBot[];
  totals: { threads: number; messages: number; files: { copied: number; copiedBytes: number; skipped: number; skippedBytes: number } };
  budgetBytes: number;
}

/** Where a source harness keeps its conversations, and how to read them. */
export interface HistorySource {
  /** The project imported threads land in, one per bot. */
  project: string;
  /** Prepended to receipt keys, so two sources never share one. */
  receiptPrefix: string;
  /** Whether the bot has a conversation store, without opening it. */
  available(root: string, sourceId: string, fs?: ReaderFs): boolean;
  plan(root: string, sourceId: string, ctx: HistoryPlanContext): { plan: BotHistoryPlan | null; unreadable: boolean };
  /** The reader copied files are read through. */
  reader(root: string, fs?: ReaderFs): SourceReader;
}

export interface HistoryPlanContext {
  fs?: ReaderFs;
  referencer: SecretReferencer;
  timeZone: string;
  maxThreadMessages?: number;
  /** Oldest activity to import, in ms; the source's default when omitted. */
  since?: number;
}

export const GROKBOT_HISTORY: HistorySource = {
  project: HISTORY_PROJECT,
  receiptPrefix: "",
  available: (root, sourceId, fs) => hasTranscript(historyReader(root, fs), sourceId),
  plan(root, sourceId, ctx) {
    const reader = historyReader(root, ctx.fs);
    const read = readTranscript(reader, sourceId);
    if (!read.ok) return { plan: null, unreadable: read.reason === "unreadable" };
    return {
      unreadable: false,
      plan: planBotHistory(sourceId, read.entries, {
        timeZone: ctx.timeZone,
        referencer: ctx.referencer,
        locate: (ref) => locateFile(reader, sourceId, ref),
        ...(ctx.maxThreadMessages ? { maxThreadMessages: ctx.maxThreadMessages } : {}),
      }),
    };
  },
  reader: historyReader,
};

export interface HistoryOptions {
  /** The source harness; Grok Bot when omitted. */
  source?: HistorySource;
  since?: number;
  fs?: ReaderFs;
  referencer?: SecretReferencer;
  /** Bytes the files may take; the quota left minus a margin when omitted. */
  budget?: number;
  timeZone?: string;
  maxThreadMessages?: number;
}

interface Planned {
  target: HistoryTarget;
  plan: BotHistoryPlan | null;
  unreadable: boolean;
}

function planAll(root: string, targets: readonly HistoryTarget[], options: HistoryOptions): { reader: SourceReader; planned: Planned[] } {
  const source = options.source ?? GROKBOT_HISTORY;
  const referencer = options.referencer ?? createSecretReferencer();
  const planned = targets.map((target): Planned => ({
    target,
    ...source.plan(root, target.sourceId, {
      referencer,
      timeZone: options.timeZone ?? DEFAULT_RULES.timeZone,
      ...(options.fs ? { fs: options.fs } : {}),
      ...(options.maxThreadMessages ? { maxThreadMessages: options.maxThreadMessages } : {}),
      ...(options.since !== undefined ? { since: options.since } : {}),
    }),
  }));
  return { reader: source.reader(root, options.fs), planned };
}

const storedCheck = (store: HistoryAttachmentStore) => (file: HistoryFile) => {
  const extension = storedExtension(file);
  return Boolean(extension && store.has(uploadIdFor(file.key), extension));
};

export function previewHistory(
  root: string,
  result: ConversionResult,
  deps: Pick<HistoryDeps, "historyReceipt" | "threadExists" | "attachments"> & { bots(): BotLike[] },
  options: HistoryOptions & { requested: boolean },
): HistoryPreview {
  const source = options.source ?? GROKBOT_HISTORY;
  const targets = historyTargets(result, deps.bots());
  const budget = options.budget ?? defaultHistoryBudget(deps.attachments.availableBytes());
  const empty = { threads: 0, messages: 0, files: { copied: 0, copiedBytes: 0, skipped: 0, skippedBytes: 0 } };
  if (!options.requested) {
    return { requested: false, available: targets.filter((target) => source.available(root, target.sourceId, options.fs)).length, bots: [], totals: empty, budgetBytes: budget };
  }
  const { planned } = planAll(root, targets, options);
  const pendingFiles = new Map<string, HistoryFile[]>();
  const counts = planned.map(({ target, plan }) => {
    let already = 0;
    const files: HistoryFile[] = [];
    for (const thread of plan?.threads ?? []) {
      if (receiptFor(deps, source, target.sourceId, thread.key, target.botId).done) already++;
      else files.push(...thread.messages.flatMap((message) => message.files));
    }
    pendingFiles.set(target.sourceId, files);
    return already;
  });
  const allocation = allocateFiles([...pendingFiles.values()].flat(), budget, storedCheck(deps.attachments));
  const bots = planned.flatMap(({ target, plan, unreadable }, index): HistoryPreviewBot[] => {
    if (!unreadable && !plan?.threads.length) return [];
    const unique = new Map((pendingFiles.get(target.sourceId) ?? []).map((file) => [file.key, file]));
    const copied = [...unique.values()].filter((file) => allocation.copy.has(file.key));
    const skipped = [...unique.values()].filter((file) => !allocation.copy.has(file.key));
    return [{
      key: target.key,
      name: scanText(target.name).length ? "(name hidden)" : target.name,
      threads: plan?.threads.length ?? 0,
      messages: plan?.messages ?? 0,
      alreadyImported: counts[index]!,
      files: {
        copied: copied.length,
        copiedBytes: copied.reduce((sum, file) => sum + file.bytes, 0),
        skipped: skipped.length,
        skippedBytes: skipped.reduce((sum, file) => sum + file.bytes, 0),
      },
      unreadable,
    }];
  });
  const totals = bots.reduce((sum, bot) => ({
    threads: sum.threads + bot.threads,
    messages: sum.messages + bot.messages,
    files: {
      copied: sum.files.copied + bot.files.copied,
      copiedBytes: sum.files.copiedBytes + bot.files.copiedBytes,
      skipped: sum.files.skipped + bot.files.skipped,
      skippedBytes: sum.files.skippedBytes + bot.files.skippedBytes,
    },
  }), empty);
  return { requested: true, available: bots.filter((bot) => !bot.unreadable).length, bots, totals, budgetBytes: budget };
}

// ── apply ──────────────────────────────────────────────────────────────

export interface HistoryApplyResult {
  threads: number;
  messages: number;
  /** Threads a previous run imported that are still there. */
  alreadyImported: number;
  files: { copied: number; copiedBytes: number; tooLarge: number; unsupported: number; missing: number };
  /** Bots that received history, for the client's store. */
  botIds: string[];
  /** Grok Bots whose conversation store could not be read. */
  unreadable: string[];
  secretRefs: Array<SecretReference & { bot: string }>;
  hiddenMessages: number;
}

const nextTick = () => new Promise<void>((resolve) => setImmediate(resolve));

/** Import the history of every Grok Bot that is in Atomic. Each thread is
 * created, filled in one transaction with its receipt, then archived: it
 * stays searchable and openable without crowding the sidebar. Anything this
 * run created is removed again if a step fails. */
export async function applyHistory(
  root: string,
  result: ConversionResult,
  deps: HistoryDeps & { bots(): BotLike[] },
  options: HistoryOptions = {},
): Promise<HistoryApplyResult> {
  const source = options.source ?? GROKBOT_HISTORY;
  const targets = historyTargets(result, deps.bots()).filter((target) => target.botId);
  const peerBots = new Map(targets.map((target) => [target.sourceId, target.botId!]));
  const { reader, planned } = planAll(root, targets, options);
  const out: HistoryApplyResult = {
    threads: 0,
    messages: 0,
    alreadyImported: 0,
    files: { copied: 0, copiedBytes: 0, tooLarge: 0, unsupported: 0, missing: 0 },
    botIds: [],
    unreadable: planned.filter((entry) => entry.unreadable).map((entry) => entry.target.name),
    secretRefs: [],
    hiddenMessages: 0,
  };

  const work: Array<{ target: HistoryTarget; threads: Array<{ thread: PlannedThread; receipt: string }> }> = [];
  for (const { target, plan } of planned) {
    if (!plan) continue;
    const threads = plan.threads.flatMap((thread) => {
      const state = receiptFor(deps, source, target.sourceId, thread.key, target.botId);
      if (state.done) out.alreadyImported++;
      return state.done ? [] : [{ thread, receipt: state.key }];
    });
    if (threads.length) {
      work.push({ target, threads });
      for (const ref of plan.secretRefs) out.secretRefs.push({ ...ref, bot: target.name });
      out.hiddenMessages += plan.hidden;
    }
  }
  const budget = options.budget ?? defaultHistoryBudget(deps.attachments.availableBytes());
  const stored = storedCheck(deps.attachments);
  const allocation = allocateFiles(work.flatMap((item) => item.threads.flatMap(({ thread }) => thread.messages.flatMap((message) => message.files))), budget, stored);
  out.files.tooLarge = allocation.tooLarge.size;
  out.files.unsupported = allocation.unsupported.size;
  out.files.missing = allocation.missing.size;

  const saved = new Map<string, SavedHistoryFile>();
  const tried = new Set<string>();
  const createdThreads: Array<{ botId: string; threadId: string }> = [];
  const createdProjects: Array<{ botId: string; projectId: string }> = [];
  const createdFiles: string[] = [];
  const save = async (file: HistoryFile) => {
    if (tried.has(file.key) || !allocation.copy.has(file.key) || !file.sourcePath || !file.mime) return;
    tried.add(file.key);
    const uploadId = uploadIdFor(file.key);
    const extension = storedExtension(file);
    const existed = Boolean(extension && deps.attachments.has(uploadId, extension));
    try {
      const bytes = reader.readBytes(file.sourcePath, { maxBytes: file.image ? IMAGE_MAX_BYTES : FILE_MAX_BYTES });
      if (!bytes) throw new Error("gone");
      const copy = file.image
        ? deps.attachments.saveImage(bytes, file.mime, uploadId)
        : { ...(await deps.attachments.saveFile(bytes, file.name, file.mime, uploadId)), mime: file.mime };
      saved.set(file.key, { path: copy.path, mime: copy.mime });
      if (!existed) {
        createdFiles.push(copy.path);
        out.files.copiedBytes += file.bytes;
      }
      out.files.copied++;
    } catch {
      // The quota filled up or the file changed: it is listed in the thread instead.
      out.files.tooLarge++;
    }
  };

  try {
    for (const { target, threads } of work) {
      const botId = target.botId!;
      let project = deps.listProjects(botId).find((candidate) => candidate.name === source.project);
      if (!project) {
        const created = deps.createProject(botId, source.project);
        if (!created) throw new Error(`Could not add the ${source.project} project to ${target.name}.`);
        project = { id: created.id, name: source.project };
        createdProjects.push({ botId, projectId: created.id });
      }
      for (const { thread, receipt } of threads) {
        for (const message of thread.messages) for (const file of message.files) await save(file);
        const rendered = renderThread(thread, saved, (sourceId) => peerBots.get(sourceId));
        if (!rendered.messages.length) continue;
        const created = deps.createThread(botId, thread.title, project.id);
        if (!created) throw new Error(`Could not add a history thread to ${target.name}.`);
        createdThreads.push({ botId, threadId: created.threadId });
        deps.importHistoryThread(receipt, JSON.stringify({ botId, threadId: created.threadId }), created.threadId, rendered.messages, rendered.activeLeafId);
        deps.archiveThread(botId, created.threadId);
        out.threads++;
        out.messages += rendered.messages.length;
        // A big history takes a while; let the server answer other requests between threads.
        await nextTick();
      }
      if (!out.botIds.includes(botId)) out.botIds.push(botId);
    }
  } catch (error) {
    for (const thread of createdThreads.reverse()) deps.deleteThread(thread.botId, thread.threadId);
    for (const project of createdProjects) deps.deleteProject(project.botId, project.projectId);
    for (const path of createdFiles) deps.attachments.remove(path);
    throw error;
  }
  return out;
}
