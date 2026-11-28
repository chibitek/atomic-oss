import type { Message, WaitStatus } from "./atomic";
import type { HistoryEntry, HistoryScope } from "./history";
import { imageRefs, stripImageTags, type ImageRef } from "./images";

export interface Step {
  name: string;
  ok: boolean;
}

export interface ViewMessage {
  id: string;
  role: "you" | "bot" | "event" | "steps" | "interrupted";
  author: string;
  text: string;
  markdown: boolean;
  /** For "steps": the tool calls between two messages, collapsed into one line. */
  steps?: Step[];
  /** For "steps": from the request that started the turn to the turn's last message. */
  durationMs?: number;
  /** Shown before Atomic has stored it. */
  pending?: boolean;
  /** Images sent with the message, or made by the bot. */
  images?: ImageRef[];
}

export type ChatStatus = "idle" | "working" | "needs-person" | "failed" | "stalled";

export interface BotOption {
  id: string;
  name: string;
  role: string;
}

export interface AttachmentChip {
  id: string;
  label: string;
  detail: string;
  /** An image chip: its thumbnail arrives in an "image" message under this id. */
  image?: boolean;
}

export interface QueuedChip {
  id: string;
  preview: string;
}

export interface HomeState {
  scope: HistoryScope;
  entries: HistoryEntry[];
  loading: boolean;
}

export interface ChatViewState {
  /** "view" is the side bar (with the Chats list); "panel" is an editor tab. */
  surface: "view" | "panel";
  mode: "home" | "chat";
  connected: boolean;
  botId: string;
  botName: string;
  title: string;
  threadId?: string;
  messages: ViewMessage[];
  status: ChatStatus;
  error?: string;
  /** What Retry does for the error shown. */
  retry?: "send" | "reload";
  hasMore: boolean;
  bots: BotOption[];
  /** The bot the next new chat starts with. */
  nextBotId: string;
  attachments: AttachmentChip[];
  home?: HomeState;
  /** Whether this platform can dictate (Atomic's speech helper is macOS only). */
  dictation: boolean;
  dictating: boolean;
  /** Why dictation stopped or could not start, shown under the composer. */
  dictationNote?: string;
  /** Messages typed while the bot works, sent in order when it settles. */
  queued: QueuedChip[];
  /** When the running turn's request was sent (epoch ms), for the elapsed timer. */
  workingSince?: number;
  /** Stop was pressed and Atomic has not settled the turn yet. */
  stopping: boolean;
  /** Why Stop could not work, shown under the composer. */
  stopNote?: string;
  /** Why an image could not be attached, shown under the composer. */
  attachNote?: string;
  /** "Synced with Atomic", shown the first time this editor opens a chat. */
  syncedNotice: boolean;
}

function senderName(from: unknown): string | undefined {
  if (typeof from === "string" && from.trim()) return from.trim();
  if (from && typeof from === "object" && typeof (from as { name?: unknown }).name === "string") return (from as { name: string }).name;
  return undefined;
}

export function messageTime(message: Pick<Message, "at">): number | undefined {
  const time = typeof message.at === "number" ? message.at : typeof message.at === "string" ? Date.parse(message.at) : NaN;
  return Number.isFinite(time) && time > 0 ? time : undefined;
}

/** Kinds the Atomic app keeps out of the conversation itself: a turn's digest (a summary for bots), context compaction and session dividers. */
const INTERNAL_KINDS = new Set(["digest", "compaction", "session-divider"]);

export function toViewMessages(messages: Message[], botName: string): ViewMessage[] {
  const out: ViewMessage[] = [];
  // The current turn: its request, when it was sent, and its tool-step lines.
  let request: Message | undefined;
  let turnStart: number | undefined;
  let turnSteps: ViewMessage[] = [];
  const endTurn = () => {
    if (request?.requestCancelled) out.push({ id: `${request.id}:interrupted`, role: "interrupted", author: botName, text: "Interrupted", markdown: false });
  };
  for (const message of messages) {
    const images = imageRefs(message.images);
    const text = typeof message.text === "string" ? (images.length ? stripImageTags(message.text) : message.text.trim()) : "";
    const withImages = images.length ? { images } : {};
    const at = messageTime(message);
    if (message.role === "user") {
      endTurn();
      request = message;
      turnStart = at;
      turnSteps = [];
      if (text || images.length) out.push({ id: message.id, role: "you", author: senderName(message.from) ?? "You", text, markdown: true, ...withImages });
      continue;
    }
    if (at !== undefined && turnStart !== undefined) for (const steps of turnSteps) steps.durationMs = Math.max(0, at - turnStart);
    // Their time still ends the turn's "Worked for" span above.
    if (message.kind && INTERNAL_KINDS.has(message.kind)) continue;
    if (message.tool) {
      const step = { name: message.tool.spoken || message.tool.name || "a tool", ok: message.tool.ok !== false };
      const last = out[out.length - 1];
      if (last?.role === "steps") last.steps = [...last.steps!, step];
      else {
        const steps: ViewMessage = { id: message.id, role: "steps", author: botName, text: "", markdown: false, steps: [step] };
        if (at !== undefined && turnStart !== undefined) steps.durationMs = Math.max(0, at - turnStart);
        turnSteps.push(steps);
        out.push(steps);
      }
      continue;
    }
    if (message.card) {
      if (!message.card.answered && !message.card.dismissed) {
        out.push({ id: message.id, role: "event", author: botName, text: `Waiting for your answer in Atomic: ${message.card.title ?? "a question"}`, markdown: false });
      }
      continue;
    }
    if (message.connector) {
      if (!message.connector.dismissed && !message.connector.resumed) {
        out.push({ id: message.id, role: "event", author: botName, text: `Needs ${message.connector.label ?? "a connection"} set up in Atomic`, markdown: false });
      }
      continue;
    }
    if (message.secret) {
      if (!message.secret.provided && !message.secret.dismissed) {
        out.push({ id: message.id, role: "event", author: botName, text: `Needs ${message.secret.label ?? "a secret"} entered in Atomic`, markdown: false });
      }
      continue;
    }
    if (message.kind === "screen") {
      out.push({ id: message.id, role: "event", author: botName, text: "Took a screenshot (view it in Atomic)", markdown: false });
      continue;
    }
    if (!text && !images.length) continue;
    if (message.role === "bot") out.push({ id: message.id, role: "bot", author: senderName(message.from) ?? botName, text, markdown: true, ...withImages });
    else out.push({ id: message.id, role: "event", author: "Atomic", text, markdown: false });
  }
  endTurn();
  return out;
}

/** When the latest request was sent: the start of the turn a working bot is on. */
export function latestRequestTime(messages: readonly Message[]): number | undefined {
  for (let index = messages.length - 1; index >= 0; index--) {
    if (messages[index]!.role === "user") return messageTime(messages[index]!);
  }
  return undefined;
}

/** A sent message Atomic has not returned yet, and how many of the person's messages it already had. */
export interface PendingSend {
  message: ViewMessage;
  userCountBefore: number;
}

export const userCount = (messages: readonly ViewMessage[]) => messages.filter((message) => message.role === "you" && !message.pending).length;

/** Keeps the optimistic message on screen until a read shows Atomic stored it. */
export function withPending(messages: ViewMessage[], pending: PendingSend | undefined): { messages: ViewMessage[]; pending: PendingSend | undefined } {
  if (!pending) return { messages, pending };
  if (userCount(messages) > pending.userCountBefore) return { messages, pending: undefined };
  return { messages: [...messages, pending.message], pending };
}

export function statusFromWait(status: WaitStatus): ChatStatus {
  if (status === "timed-out") return "working";
  if (status === "settled" || status === "interrupted") return "idle";
  return status;
}
