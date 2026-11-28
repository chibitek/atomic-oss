// The assistant tools Atomic offers a connected editor, typed.
import type { McpClient } from "./mcp-client";

export type Activity = "working" | "waiting-on-you" | "idle" | "no-signal" | "dead" | string;

export interface Thread {
  taskId: string;
  title?: string;
  createdAt?: string | number;
  busy?: boolean;
  activity?: Activity;
  active?: boolean;
}

export interface Bot {
  id: string;
  name: string;
  title?: string;
  description?: string;
  section?: string | null;
  chiefOfStaff: boolean;
  busy: boolean;
  activity?: Activity;
  unread?: boolean;
  activeTaskId?: string;
  tasks: Thread[];
}

export interface Message {
  id: string;
  at?: string | number;
  role: "user" | "bot" | "system" | string;
  kind?: string;
  text?: string;
  from?: unknown;
  /** Who typed a user message: a connected editor, a person, an assistant. */
  sender?: { name?: string; id?: string };
  /** The request this user message started was stopped. */
  requestCancelled?: boolean;
  /** Images on the message (id, name, mime, size), from Atomic 0.1.111. */
  images?: unknown;
  tool?: { name?: string; ok?: boolean; spoken?: string };
  card?: { title?: string; subtitle?: string; answered?: boolean; dismissed?: boolean };
  connector?: { label?: string; dismissed?: boolean; resumed?: boolean };
  secret?: { label?: string; provided?: boolean; dismissed?: boolean };
}

export type WaitStatus = "settled" | "interrupted" | "needs-person" | "failed" | "stalled" | "timed-out";

export interface WaitResult {
  status: WaitStatus;
  reply: string | null;
  note?: string;
}

/** An image going out with a message. */
export interface OutgoingImage {
  name: string;
  mime: string;
  base64: string;
}

const wireImages = (images: readonly OutgoingImage[]) =>
  images.length ? { images: images.map((image) => ({ name: image.name, mime_type: image.mime, data_base64: image.base64 })) } : {};

export class StopUnsupported extends Error {
  constructor() {
    super("Update Atomic to stop from the editor");
  }
}

export type BotStatus = "working" | "waiting" | "idle";

export function botStatus(bot: Pick<Bot, "busy" | "activity">): BotStatus {
  if (bot.activity === "waiting-on-you") return "waiting";
  if (bot.busy || bot.activity === "working") return "working";
  return "idle";
}

/** Chibi (the top-level Chief of Staff) first, then the rest by name. */
export function orderBots(bots: Bot[]): Bot[] {
  const rank = (bot: Bot) => (bot.chiefOfStaff ? (bot.section ? 1 : 0) : 2);
  return [...bots].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function recentThreads(bot: Bot, limit = 10): Thread[] {
  const time = (thread: Thread) => {
    const value = typeof thread.createdAt === "number" ? thread.createdAt : Date.parse(String(thread.createdAt ?? ""));
    return Number.isFinite(value) ? value : 0;
  };
  return [...bot.tasks].sort((a, b) => time(b) - time(a)).slice(0, limit);
}

export class AtomicApi {
  constructor(private readonly client: McpClient) {}

  async listBots(): Promise<Bot[]> {
    const data = await this.client.tool<{ bots?: Bot[] }>("list_bots");
    return orderBots((data.bots ?? []).map((bot) => ({ ...bot, tasks: Array.isArray(bot.tasks) ? bot.tasks : [] })));
  }

  async readThread(bot: string, threadId: string, limit = 60): Promise<{ bot?: Bot; messages: Message[]; hasMore: boolean }> {
    const data = await this.client.tool<{ bot?: Bot; messages?: Message[]; hasMore?: boolean }>("read_thread", { bot, thread_id: threadId, limit });
    return { bot: data.bot, messages: Array.isArray(data.messages) ? data.messages : [], hasMore: Boolean(data.hasMore) };
  }

  async startThread(bot: string, message: string, title?: string, images: readonly OutgoingImage[] = []): Promise<{ botId: string; botName: string; threadId: string }> {
    const data = await this.client.tool<{ bot_id: string; bot_name: string; thread_id: string }>("start_thread", { bot, message, ...(title ? { title } : {}), ...wireImages(images) }, images.length ? 120_000 : undefined);
    return { botId: data.bot_id, botName: data.bot_name, threadId: data.thread_id };
  }

  async sendToThread(bot: string, threadId: string, message: string, images: readonly OutgoingImage[] = []): Promise<void> {
    await this.client.tool("send_to_thread", { bot, thread_id: threadId, message, ...wireImages(images) }, images.length ? 120_000 : undefined);
  }

  /** One image from a thread, base64. Atomic before 0.1.111 has no read_image. */
  async readImage(threadId: string, imageId: string): Promise<{ mime: string; base64: string }> {
    const data = await this.client.tool<{ mime_type?: string; data_base64?: string }>("read_image", { thread_id: threadId, image_id: imageId }, 60_000);
    if (typeof data.mime_type !== "string" || typeof data.data_base64 !== "string") throw new Error("Atomic did not return the image");
    return { mime: data.mime_type, base64: data.data_base64 };
  }

  /** Stops the bot's running turn in this thread. Atomic before 0.1.111 has no stop_thread: that throws StopUnsupported. */
  async stopThread(bot: string, threadId: string): Promise<{ wasWorking: boolean }> {
    try {
      const data = await this.client.tool<{ was_working?: boolean }>("stop_thread", { bot, thread_id: threadId });
      return { wasWorking: Boolean(data.was_working) };
    } catch (error) {
      if (error instanceof Error && /unknown tool/i.test(error.message)) throw new StopUnsupported();
      throw error;
    }
  }

  async waitThread(bot: string, threadId: string, timeoutSeconds = 20): Promise<WaitResult> {
    const data = await this.client.tool<WaitResult>("wait_thread", { bot, thread_id: threadId, timeout_seconds: timeoutSeconds }, (timeoutSeconds + 30) * 1_000);
    return { status: data.status, reply: data.reply ?? null, ...(data.note ? { note: data.note } : {}) };
  }
}
