// The tools a connected assistant (Claude Code) sees when the MCP server runs
// with ATOMIC_ASSISTANT_TOKEN_FILE. They speak in threads, the way a person
// works with the team: find a bot (or Chibi), open a thread, send, wait for
// the reply, read it, post to a room. Each one maps onto the general tools in
// mcp-server.ts; the server's own assistant scope (request-auth.ts
// ASSISTANT_ALLOW) is what actually limits them.
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";

import type { McpToolDefinition } from "./mcp-server.ts";

type Fetcher = (path: string, options?: RequestInit) => Promise<any>;
type Delegate = (name: string, args: Record<string, unknown>, fetcher: Fetcher, signal?: AbortSignal) => Promise<unknown>;

export const ASSISTANT_TOKEN_PREFIX = "omb_asst_";
const MAX_WAIT_SECONDS = 900;
const WAIT_SLICE_SECONDS = 120;

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const ADDITIVE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
const AGENT_ACTION = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

const BOT = { type: "string", description: "Bot id or name. \"Chibi\" (or \"chief\") finds the team's Chief of Staff." } as const;

/** The app composer's own limits (server/turn-images.ts, server/attachments.ts). */
export const IMAGE_MAX_COUNT = 4;
export const IMAGE_MAX_BYTES = 10 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

const IMAGES = {
  type: "array",
  description: `Up to ${IMAGE_MAX_COUNT} images (PNG, JPEG, GIF or WebP, ${IMAGE_MAX_BYTES / (1024 * 1024)} MB each) sent with the message.`,
  items: {
    type: "object",
    properties: {
      name: { type: "string", description: "File name shown with the image." },
      mime_type: { type: "string", enum: IMAGE_TYPES },
      data_base64: { type: "string", description: "The image bytes, base64." },
    },
    required: ["mime_type", "data_base64"],
    additionalProperties: false,
  },
} as const;

const BASE_TOOLS: McpToolDefinition[] = [
  {
    name: "list_bots",
    description: "List the Atomic team: each bot's id, name, role, whether it is the Chief of Staff (Chibi), what it is doing, and its threads.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "list_rooms",
    description: "List Atomic rooms (multi-bot channels) with their members and active thread.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "list_routines",
    description: "List scheduled routines: what runs, for which bot or room, whether it is on, and when it runs next.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ_ONLY,
  },
  {
    name: "start_thread",
    description: "Open a new thread with a bot (or Chibi to delegate across the team) and send the first message. It opens beside the person's own threads. Returns thread_id; follow with wait_thread.",
    inputSchema: {
      type: "object",
      properties: {
        bot: BOT,
        message: { type: "string", description: "What you want done. Be specific about the result you want back." },
        title: { type: "string", description: "Optional thread title." },
        images: IMAGES,
      },
      required: ["bot", "message"],
      additionalProperties: false,
    },
    annotations: AGENT_ACTION,
  },
  {
    name: "send_to_thread",
    description: "Send a follow-up message into an existing thread with a bot.",
    inputSchema: {
      type: "object",
      properties: {
        bot: BOT,
        thread_id: { type: "string" },
        message: { type: "string" },
        images: IMAGES,
      },
      required: ["bot", "thread_id", "message"],
      additionalProperties: false,
    },
    annotations: AGENT_ACTION,
  },
  {
    name: "stop_thread",
    description: "Stop a bot's running turn in one of its threads, like pressing Stop in Atomic. Only that thread stops; it does nothing when the bot is not working there.",
    inputSchema: {
      type: "object",
      properties: {
        bot: BOT,
        thread_id: { type: "string" },
      },
      required: ["bot", "thread_id"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  {
    name: "wait_thread",
    description: "Wait for a bot to finish in a thread and return its reply. Status is settled, interrupted (someone pressed Stop), needs-person (an approval or input is waiting for the person in Atomic; you cannot answer it), failed, stalled, or timed-out (call again to keep waiting).",
    inputSchema: {
      type: "object",
      properties: {
        bot: BOT,
        thread_id: { type: "string" },
        timeout_seconds: { type: "integer", minimum: 1, maximum: MAX_WAIT_SECONDS, description: "Maximum wait (default 300)." },
      },
      required: ["bot", "thread_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "read_thread",
    description: "Read recent messages in a bot's thread (defaults to its active thread) or a room.",
    inputSchema: {
      type: "object",
      properties: {
        bot: BOT,
        room_id: { type: "string", description: "Read a room instead of a bot." },
        thread_id: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 200, description: "Messages to return (default 30)." },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "read_image",
    description: "Get one image from a thread (sent with a message or made by a bot) as base64. read_thread lists each message's images with their ids.",
    inputSchema: {
      type: "object",
      properties: {
        thread_id: { type: "string" },
        image_id: { type: "string", description: "The id from a message's images in read_thread." },
      },
      required: ["thread_id", "image_id"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "post_to_room",
    description: "Post a message to a room's active thread. The room's bots may answer.",
    inputSchema: {
      type: "object",
      properties: {
        room_id: { type: "string" },
        message: { type: "string" },
      },
      required: ["room_id", "message"],
      additionalProperties: false,
    },
    annotations: AGENT_ACTION,
  },
  {
    name: "atomic_engine",
    description: "Hand work to Atomic Engine (Auto): Atomic runs it on its own engine, which uses the person's subscriptions first, then free and local models, and fails over by itself. Runs as a new thread with Chibi (or the bot you name) and waits for the reply. Returns status and reply like wait_thread; on timed-out or needs-person, call wait_thread with the returned bot and thread_id.",
    inputSchema: {
      type: "object",
      properties: {
        task: { type: "string", description: "The work to hand over. Say what result you want back." },
        bot: { ...BOT, description: "Optional: a bot on Atomic Engine (Auto). Defaults to Chibi." },
        title: { type: "string", description: "Optional thread title." },
        timeout_seconds: { type: "integer", minimum: 1, maximum: MAX_WAIT_SECONDS, description: "Maximum wait (default 300)." },
      },
      required: ["task"],
      additionalProperties: false,
    },
    annotations: AGENT_ACTION,
  },
];

const CREATE_TOOLS: McpToolDefinition[] = [
  {
    name: "create_bot",
    description: "Create a bot with a name, role title and description. Permissions and engine are left to the person.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        title: { type: "string" },
        description: { type: "string" },
        section: { type: "string" },
      },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: ADDITIVE,
  },
  {
    name: "create_room",
    description: "Create a room from existing bots.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        member_ids: { type: "array", items: { type: "string" }, minItems: 1, uniqueItems: true },
        bulletin: { type: "string" },
      },
      required: ["name", "member_ids"],
      additionalProperties: false,
    },
    annotations: ADDITIVE,
  },
];

export function assistantTools(allowCreate: boolean): McpToolDefinition[] {
  return allowCreate ? [...BASE_TOOLS, ...CREATE_TOOLS] : BASE_TOOLS;
}

export const ASSISTANT_INSTRUCTIONS =
  "You are working with the person's Atomic AI team. To hand a task to Atomic Engine (Auto), call atomic_engine. Delegate with start_thread (to Chibi for work that spans the team, " +
  "or to one bot), then wait_thread for the reply and report it back. You cannot approve bots' tool calls: when " +
  "wait_thread says needs-person, tell the person to answer it in Atomic, then wait again.";

/** Read the token from its owner-only file. Refuses a file others can read. */
export function readAssistantToken(file: string): string {
  let fd: number | undefined;
  try {
    fd = openSync(file, constants.O_RDONLY | (process.platform === "win32" ? 0 : constants.O_NOFOLLOW));
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("the Atomic assistant token path is not a file");
    if (process.platform !== "win32" && (stat.mode & 0o077) !== 0) {
      throw new Error("the Atomic assistant token file must be private (chmod 600)");
    }
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const token = readFileSync(file, "utf8").trim();
  if (!token.startsWith(ASSISTANT_TOKEN_PREFIX)) throw new Error("the Atomic assistant token file does not hold an assistant token; connect again in Atomic Settings");
  return token;
}

/** Only this computer: the token must never travel to another host. */
export function assertLoopbackUrl(url: string): void {
  const host = new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1") {
    throw new Error("A connected assistant only talks to Atomic on this computer (127.0.0.1)");
  }
}

export class AssistantToolError extends Error {}

function str(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || !value.trim()) throw new AssistantToolError(`${key} is required`);
  return value.trim();
}

function list(value: unknown): Array<Record<string, any>> {
  return Array.isArray(value) ? value.filter((item) => item && typeof item === "object") : [];
}

/** A bot by id, then by exact name (any case); "chibi" or "chief" falls
 * back to the Chief of Staff when no bot has that name. */
export function resolveBot(bots: Array<Record<string, any>>, ref: string): Record<string, any> {
  const wanted = ref.trim().toLowerCase();
  const byId = bots.find((bot) => bot.id === ref.trim());
  if (byId) return byId;
  const byName = bots.filter((bot) => String(bot.name ?? "").trim().toLowerCase() === wanted);
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) throw new AssistantToolError(`More than one bot is named "${ref}"; use its id: ${byName.map((bot) => bot.id).join(", ")}`);
  if (wanted === "chibi" || wanted === "chief" || wanted === "chief of staff") {
    const chiefs = bots.filter((bot) => bot.chiefOfStaff);
    if (chiefs.length === 1) return chiefs[0]!;
    if (chiefs.length > 1) {
      const top = chiefs.filter((bot) => !bot.section);
      if (top.length === 1) return top[0]!;
      throw new AssistantToolError(`Several teams have a Chief of Staff; use one of: ${chiefs.map((bot) => `${bot.name} (${bot.id})`).join(", ")}`);
    }
    throw new AssistantToolError("This team has no Chief of Staff yet; pick a bot from list_bots");
  }
  throw new AssistantToolError(`No bot "${ref}"; call list_bots to see the team`);
}

export interface OutgoingImage {
  name: string;
  mime: string;
  bytes: Buffer;
}

/** Checks images against the composer's limits before anything is stored. */
export function decodeImages(value: unknown): OutgoingImage[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new AssistantToolError("images must be a list");
  if (value.length > IMAGE_MAX_COUNT) throw new AssistantToolError(`Send no more than ${IMAGE_MAX_COUNT} images at a time`);
  return value.map((item, index) => {
    const entry = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
    const mime = typeof entry.mime_type === "string" ? entry.mime_type.toLowerCase() : "";
    if (!IMAGE_TYPES.includes(mime)) throw new AssistantToolError(`images[${index}] must be PNG, JPEG, GIF or WebP`);
    const data = typeof entry.data_base64 === "string" ? entry.data_base64.replace(/^data:[^,]*,/, "").replace(/\s+/g, "") : "";
    if (!data || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new AssistantToolError(`images[${index}] is not base64`);
    if (Math.floor((data.length * 3) / 4) > IMAGE_MAX_BYTES + 3) throw new AssistantToolError(`images[${index}] is larger than ${IMAGE_MAX_BYTES / (1024 * 1024)} MB`);
    const bytes = Buffer.from(data, "base64");
    if (!bytes.byteLength) throw new AssistantToolError(`images[${index}] is empty`);
    if (bytes.byteLength > IMAGE_MAX_BYTES) throw new AssistantToolError(`images[${index}] is larger than ${IMAGE_MAX_BYTES / (1024 * 1024)} MB`);
    const name = typeof entry.name === "string" && entry.name.trim() ? entry.name.trim().slice(0, 200) : `image-${index + 1}`;
    return { name, mime, bytes };
  });
}

/** The message's words; with images they may be empty, the way the composer sends a lone picture. */
function messageText(args: Record<string, unknown>): string {
  const images = decodeImages(args.images);
  return images.length ? (typeof args.message === "string" ? args.message.trim() : "") : str(args, "message");
}

/** The same markup the app composer writes (src/lib/composer-attachments.ts). */
function imageTag(path: string, name: string): string {
  const escape = (value: string) => value
    .replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll("\t", "&#9;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;");
  return `<attached-image path="${escape(path)}" name="${escape(name)}" />`;
}

/** Stores each image in the thread's bot conversation, then returns the message that references them. */
async function withImages(fetcher: Fetcher, botId: string, threadId: string, text: string, images: OutgoingImage[]): Promise<string> {
  const tags: string[] = [];
  for (const image of images) {
    const saved = await fetcher(`/api/bots/${encodeURIComponent(botId)}/threads/${encodeURIComponent(threadId)}/images`, {
      method: "POST",
      headers: { "Content-Type": image.mime },
      body: new Uint8Array(image.bytes),
    });
    if (typeof saved?.path !== "string") throw new Error("Atomic did not store the image");
    tags.push(imageTag(saved.path, image.name));
  }
  return [text, ...tags].filter(Boolean).join("\n\n");
}

/** Each message's images, from the thread's image list (older Atomic: none). */
async function withImageList(fetcher: Fetcher, threadId: string, page: Record<string, any>): Promise<Record<string, any>> {
  const listed = await fetcher(`/api/threads/${encodeURIComponent(threadId)}/images`).catch(() => null);
  const images = list(listed?.images);
  if (!images.length) return page;
  return {
    ...page,
    messages: list(page.messages).map((message) => {
      const own = images.filter((image) => image.messageId === message.id)
        .map((image) => ({ id: image.id, name: image.name, mime: image.mime, size: image.size }));
      return own.length ? { ...message, images: own } : message;
    }),
  };
}

/** Whether the latest request in the thread was stopped; undefined when
 * these messages do not reach back to it. */
export function latestRequestStopped(messages: Array<Record<string, any>>): boolean | undefined {
  const lastUser = messages.findLast((message) => message.role === "user");
  return lastUser ? lastUser.requestCancelled === true : undefined;
}

/** Images the bot sent since the last user-role line. */
export function replyImagesOf(messages: Array<Record<string, any>>): Array<Record<string, any>> {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  return messages.slice(lastUser + 1).filter((message) => message.role === "bot").flatMap((message) => list(message.images));
}

/** The bot's words since the last user-role line: the reply to report. Only
 * its text messages count: a turn's digest, cards and tool lines never do. */
export function latestReply(messages: Array<Record<string, any>>): string | null {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const text = messages
    .slice(lastUser + 1)
    .filter((message) => message.role === "bot" && message.kind === "text" && typeof message.text === "string" && message.text.trim())
    .map((message) => message.text.trim());
  return text.length ? text.join("\n\n") : null;
}

/** Atomic Engine (Auto) is a bot on Automatic (its tier's ladder, which
 * Atomic Engine leads) or one pinned to Atomic Engine itself. A bot pinned to
 * another engine is refused, so the hand-off never lands somewhere else. */
export const ATOMIC_ENGINE_INSTANCE = "atomic-engine";
export function atomicEngineBot(bots: Array<Record<string, any>>, ref: string | undefined): Record<string, any> {
  const bot = resolveBot(bots, ref ?? "chibi");
  const instance = bot.modelSelection?.instanceId;
  if (bot.enginePin === true && instance !== ATOMIC_ENGINE_INSTANCE) {
    throw new AssistantToolError(`${bot.name} is pinned to ${instance}, not Atomic Engine (Auto). Set it to Atomic Engine (Auto) in Atomic, or name a bot that is.`);
  }
  return bot;
}

export function createAssistantHandler(delegate: Delegate) {
  return async function handleAssistantTool(name: string, args: Record<string, unknown>, fetcher: Fetcher, signal?: AbortSignal): Promise<unknown> {
    const call = (tool: string, toolArgs: Record<string, unknown>) => delegate(tool, toolArgs, fetcher, signal) as Promise<any>;
    const bots = async () => list((await call("list_bots", {})).bots);
    switch (name) {
      case "list_bots":
        return call("list_bots", {});
      case "list_rooms":
        return { rooms: list((await call("list_channels", {})).channels) };
      case "list_routines": {
        const res = await fetcher("/api/routines");
        return {
          routines: list(res.routines).map((routine) => ({
            id: routine.id,
            name: routine.name,
            target: routine.target,
            botId: routine.botId,
            roomId: routine.groupId,
            enabled: routine.enabled,
            schedule: routine.schedule,
            nextRunAt: routine.nextRunAt,
            prompt: typeof routine.prompt === "string" ? routine.prompt.slice(0, 400) : undefined,
          })),
        };
      }
      case "start_thread": {
        const bot = resolveBot(await bots(), str(args, "bot"));
        const message = messageText(args);
        const created = await call("create_task", {
          target_type: "bot",
          target_id: bot.id,
          ...(typeof args.title === "string" && args.title.trim() ? { title: args.title.trim().slice(0, 80) } : {}),
        });
        const threadId = created.task.taskId;
        const images = decodeImages(args.images);
        await call("send_bot_message", { bot_id: bot.id, task_id: threadId, text: await withImages(fetcher, bot.id, threadId, message, images) });
        return { bot_id: bot.id, bot_name: bot.name, thread_id: threadId, next: "call wait_thread with this bot and thread_id" };
      }
      case "atomic_engine": {
        const bot = atomicEngineBot(await bots(), typeof args.bot === "string" && args.bot.trim() ? args.bot : undefined);
        const title = typeof args.title === "string" && args.title.trim() ? args.title.trim().slice(0, 80) : "Atomic Engine (Auto)";
        const created = await call("create_task", { target_type: "bot", target_id: bot.id, title });
        const threadId = created.task.taskId;
        await call("send_bot_message", { bot_id: bot.id, task_id: threadId, text: str(args, "task") });
        const waited = await handleAssistantTool("wait_thread", { bot: bot.id, thread_id: threadId, ...(args.timeout_seconds === undefined ? {} : { timeout_seconds: args.timeout_seconds }) }, fetcher, signal);
        return { engine: "Atomic Engine (Auto)", bot_name: bot.name, ...(waited as Record<string, unknown>) };
      }
      case "send_to_thread": {
        const bot = resolveBot(await bots(), str(args, "bot"));
        const threadId = str(args, "thread_id");
        const images = decodeImages(args.images);
        await call("send_bot_message", { bot_id: bot.id, task_id: threadId, text: await withImages(fetcher, bot.id, threadId, messageText(args), images) });
        return { bot_id: bot.id, thread_id: threadId, sent: true };
      }
      case "wait_thread": {
        const bot = resolveBot(await bots(), str(args, "bot"));
        const threadId = str(args, "thread_id");
        const total = Math.min(MAX_WAIT_SECONDS, Math.max(1, Math.floor(Number(args.timeout_seconds ?? 300)) || 300));
        const deadline = Date.now() + total * 1_000;
        for (;;) {
          const slice = Math.max(1, Math.min(WAIT_SLICE_SECONDS, Math.ceil((deadline - Date.now()) / 1_000)));
          const result = await call("wait_for_conversation", { target_type: "bot", target_id: bot.id, task_id: threadId, timeout_seconds: slice });
          if (result.status === "timed-out" && Date.now() < deadline) continue;
          let messages = list(result.messages);
          let status = result.status === "needs-user" ? "needs-person" : result.status;
          if (status === "settled" || status === "failed") {
            let stopped = latestRequestStopped(messages);
            if (stopped === undefined) {
              messages = list((await call("get_bot_messages", { bot_id: bot.id, task_id: threadId, limit: 100 })).messages);
              stopped = latestRequestStopped(messages);
            }
            if (stopped) status = "interrupted";
          }
          const replyImages = status === "timed-out" ? [] : replyImagesOf(list((await withImageList(fetcher, threadId, { messages })).messages));
          return {
            status,
            bot_id: bot.id,
            thread_id: threadId,
            reply: latestReply(messages),
            ...(replyImages.length ? { reply_images: replyImages } : {}),
            ...(status === "needs-person"
              ? { note: "A bot is waiting for the person (an approval, a sign-in or a secret). Ask them to answer it in Atomic, then call wait_thread again." }
              : {}),
            ...(status === "timed-out" ? { note: "Still working. Call wait_thread again to keep waiting." } : {}),
          };
        }
      }
      case "stop_thread": {
        const bot = resolveBot(await bots(), str(args, "bot"));
        const threadId = str(args, "thread_id");
        if (!/^[\w-]+$/.test(threadId)) throw new AssistantToolError("thread_id is not a valid Atomic ID");
        const stopped = await fetcher(`/api/bots/${encodeURIComponent(bot.id)}/threads/${encodeURIComponent(threadId)}/stop`, { method: "POST", body: "{}" });
        return { bot_id: bot.id, thread_id: threadId, was_working: Boolean(stopped?.wasWorking) };
      }
      case "read_thread": {
        const limit = typeof args.limit === "number" ? args.limit : 30;
        const threadId = typeof args.thread_id === "string" && args.thread_id.trim() ? args.thread_id.trim() : undefined;
        if (typeof args.room_id === "string" && args.room_id.trim()) {
          const page = await call("get_channel_messages", { channel_id: args.room_id.trim(), limit, ...(threadId ? { task_id: threadId } : {}) });
          const roomThread = String(page.taskId ?? threadId ?? "");
          return /^[\w-]+$/.test(roomThread) ? withImageList(fetcher, roomThread, page) : page;
        }
        const bot = resolveBot(await bots(), str(args, "bot"));
        const page = await call("get_bot_messages", { bot_id: bot.id, limit, ...(threadId ? { task_id: threadId } : {}) });
        return withImageList(fetcher, String(page.taskId ?? threadId), page);
      }
      case "read_image": {
        const threadId = str(args, "thread_id");
        const imageId = str(args, "image_id");
        if (!/^[\w-]+$/.test(threadId)) throw new AssistantToolError("thread_id is not a valid Atomic ID");
        if (!/^[\w.-]+$/.test(imageId)) throw new AssistantToolError("image_id is not a valid image id");
        const image = await fetcher(`/api/threads/${encodeURIComponent(threadId)}/images/${encodeURIComponent(imageId)}?encoding=base64`);
        return { thread_id: threadId, image_id: image.id, name: image.name, mime_type: image.mime, size: image.size, data_base64: image.data_base64 };
      }
      case "post_to_room":
        return call("send_channel_message", { channel_id: str(args, "room_id"), text: str(args, "message") });
      case "create_bot":
        return call("create_bot", {
          name: str(args, "name"),
          ...(typeof args.title === "string" ? { title: args.title } : {}),
          ...(typeof args.description === "string" ? { description: args.description } : {}),
          ...(typeof args.section === "string" ? { section: args.section } : {}),
        });
      case "create_room":
        return call("create_channel", {
          name: str(args, "name"),
          member_ids: args.member_ids,
          ...(typeof args.bulletin === "string" ? { bulletin: args.bulletin } : {}),
        });
      default:
        throw new AssistantToolError(`Unknown tool: ${name}`);
    }
  };
}
