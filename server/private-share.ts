// "Share with Chibi" (docs/chibitek/team-room-and-personal-bot.md, "Share
// with Chibi"). The Private Bot's owner can hand one conversation to Chibi.
// Chibi gets a new thread holding a readable copy: the person's and the
// Private Bot's words with their times, attachments by name only, and none of
// the tool internals. The original thread, the Private Bot's other chats and
// its private memory are not touched. Pure: the server supplies the messages
// and writes the result (server/index.ts, POST /api/personal-bot/share-to-chibi).
import type { WireMessage } from "../shared/wire.ts";

/** The longest copy Chibi gets. Older messages are left out first. */
export const SHARED_COPY_MAX_CHARS = 200_000;

export interface SharedCopyInput {
  /** The Private Bot's name. */
  botName: string;
  /** The shared thread's title. */
  threadTitle: string;
  /** Who the Private Bot belongs to, as their own messages are labelled. */
  personName?: string;
  /** The thread's visible conversation, oldest first. */
  messages: readonly WireMessage[];
  sharedAt: number;
  /** "October 9, 2026" */
  formatDate?: (at: number) => string;
  /** "Oct 9, 2026, 3:00 PM" */
  formatTime?: (at: number) => string;
  maxChars?: number;
}

export interface SharedCopy {
  title: string;
  text: string;
  /** How many messages the copy carries. */
  messages: number;
  /** How many older messages were left out to fit. */
  omitted: number;
}

const defaultDate = (at: number) => new Date(at).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
const defaultTime = (at: number) => new Date(at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });

/** The Chibi thread's title. */
export function sharedCopyTitle(botName: string, threadTitle: string): string {
  return `Shared from ${botName.trim() || "Private Bot"}: ${threadTitle.trim() || "Conversation"}`;
}

const ATTACHMENT_TAG = /<attached-(image|file)\b([^>]*?)\/?>/g;

function unescapeAttribute(value: string): string {
  return value.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&amp;/g, "&");
}

/** The last part of a path, never the folders it sits in. */
function fileName(path: string): string {
  const name = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
  return name || "attachment";
}

/** An attachment tag the composer wrote, as its name alone. */
function attachmentLine(kind: string, attributes: string): string {
  const name = /\bname="([^"]*)"/.exec(attributes)?.[1];
  const path = /\bpath="([^"]*)"/.exec(attributes)?.[1];
  const label = name ? unescapeAttribute(name) : path ? fileName(unescapeAttribute(path)) : "attachment";
  return `[${kind === "image" ? "Image" : "File"}: ${label}]`;
}

/** One message's words, attachments by name. Empty when there is nothing to read. */
function messageBody(message: WireMessage): string {
  const text = (message.text ?? "").replace(ATTACHMENT_TAG, (_tag, kind: string, attributes: string) => attachmentLine(kind, attributes)).trim();
  const images = (message.attachments ?? []).map((attachment) => `[Image: ${fileName(attachment.path)}]`);
  return [text, ...images].filter(Boolean).join("\n");
}

/** Only what a person reads: text messages from either side. Tool calls,
 * cards, screens, digests, compaction summaries and queued lines are left out. */
function readable(message: WireMessage): boolean {
  if (message.kind !== "text" || message.queued) return false;
  return message.role === "user" || message.role === "bot";
}

function speaker(message: WireMessage, input: SharedCopyInput): string {
  if (message.role === "bot") return input.botName.trim() || "Private Bot";
  if (message.origin === "automation") return "Routine";
  return message.sender?.name?.trim() || input.personName?.trim() || "Me";
}

/** The copy Chibi's new thread starts with. */
export function sharedCopy(input: SharedCopyInput): SharedCopy {
  const formatDate = input.formatDate ?? defaultDate;
  const formatTime = input.formatTime ?? defaultTime;
  const maxChars = input.maxChars ?? SHARED_COPY_MAX_CHARS;
  const title = sharedCopyTitle(input.botName, input.threadTitle);
  const botName = input.botName.trim() || "Private Bot";
  const threadTitle = input.threadTitle.trim() || "Conversation";
  const who = input.personName?.trim();
  const note = [
    `${who || "The owner"} shared this conversation from their Private Bot, ${botName}, on ${formatDate(input.sharedAt)}.`,
    `It is a copy of one conversation, "${threadTitle}". The original, their other private chats and their private memory stay private.`,
  ].join(" ");
  const blocks = input.messages.filter(readable).flatMap((message) => {
    const body = messageBody(message);
    return body ? [`[${formatTime(message.at)}] ${speaker(message, input)}:\n${body}`] : [];
  });
  // Newest kept first: when the conversation is too long, the oldest go.
  const kept: string[] = [];
  let size = note.length;
  for (let index = blocks.length - 1; index >= 0; index--) {
    const block = blocks[index]!;
    if (size + block.length + 2 > maxChars && kept.length > 0) break;
    kept.unshift(block.length > maxChars ? `${block.slice(0, maxChars)}\n[cut short]` : block);
    size += block.length + 2;
  }
  const omitted = blocks.length - kept.length;
  const parts = [note];
  if (omitted > 0) parts.push(`[${omitted} earlier ${omitted === 1 ? "message was" : "messages were"} left out because the conversation is long.]`);
  if (kept.length === 0) parts.push("[This conversation has no messages to copy yet.]");
  parts.push(...kept);
  return { title, text: parts.join("\n\n"), messages: kept.length, omitted };
}
