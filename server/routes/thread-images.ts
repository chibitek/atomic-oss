// Images in one conversation, for clients that reach it by id rather than
// through the attachment store as a whole (connected assistants).
//   POST /api/bots/:botId/threads/:threadId/images            raw image bytes → { path, mime, bytes }
//   GET  /api/threads/:threadId/images                        [{ id, name, mime, size, messageId }]
//   GET  /api/threads/:threadId/images/:id                    the image's bytes (?encoding=base64: JSON)
//
// The upload is the composer's own pipeline (saveImageUpload) behind a check
// that the thread is the named bot's; the caller then references the saved
// path in its message the way the composer does (<attached-image path=… />).
// Reads serve only images a message in that thread references, so knowing an
// attachment's name is not enough to read it through here.
import type { WireMessage } from "../../shared/wire.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface ThreadImage {
  /** The stored file's name (a UUID and extension); what GET takes. */
  id: string;
  /** The name the sender gave it, when there is one. */
  name: string;
  mime: string;
}

export interface ThreadImageDeps {
  /** The bot exists and the thread is one of its own conversations. */
  owns(botId: string, threadId: string): boolean;
  /** Every message in a bot's or room's thread; undefined for an unknown thread. */
  messages(threadId: string): readonly Pick<WireMessage, "id" | "text" | "attachments">[] | undefined;
  save(bytes: Buffer, mime: string): Promise<{ path: string; mime: string; bytes: number }>;
  read(id: string): { bytes: Buffer; mime: string } | null;
  /** The stored file's size in bytes, or null when it is gone. */
  size(id: string): number | null;
  /** Image types the store accepts, by MIME type. */
  accepts(mime: string): boolean;
  maxBytes: number;
}

const UPLOAD = /^\/api\/bots\/([\w-]+)\/threads\/([\w-]+)\/images$/;
const LIST = /^\/api\/threads\/([\w-]+)\/images$/;
const ONE = /^\/api\/threads\/([\w-]+)\/images\/([\w.-]+)$/;
const TAG = /<attached-image[\t ]+path="([^"\r\n]*)"(?:[\t ]+name="([^"\r\n]*)")?[\t ]*\/>/g;
const MIME_BY_EXTENSION: Record<string, string> = { png: "image/png", jpg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

function unescapeAttribute(value: string): string {
  return value
    .replaceAll("&#10;", "\n").replaceAll("&#13;", "\r").replaceAll("&#9;", "\t")
    .replaceAll("&gt;", ">").replaceAll("&lt;", "<").replaceAll("&quot;", '"').replaceAll("&amp;", "&");
}

function image(path: string, name?: string): ThreadImage | null {
  const id = path.split(/[\\/]/).at(-1) ?? "";
  const ext = /^[A-Za-z0-9-]+\.(png|jpg|gif|webp)$/.exec(id)?.[1];
  if (!ext) return null;
  return { id, name: name?.trim() || id, mime: MIME_BY_EXTENSION[ext]! };
}

/** The images one message carries: attached by a sender, or made by a bot. */
export function messageImages(message: Pick<WireMessage, "text" | "attachments">): ThreadImage[] {
  const found: ThreadImage[] = [];
  const add = (entry: ThreadImage | null) => {
    if (entry && !found.some((existing) => existing.id === entry.id)) found.push(entry);
  };
  if (typeof message.text === "string" && message.text.includes("<attached-image")) {
    for (const match of message.text.matchAll(TAG)) add(image(unescapeAttribute(match[1]!), match[2] === undefined ? undefined : unescapeAttribute(match[2])));
  }
  for (const attachment of message.attachments ?? []) if (attachment.kind === "image") add(image(attachment.path));
  return found;
}

export function createThreadImageRoutes(deps: ThreadImageDeps): RouteHandler {
  return async ({ req, res, url, path, method, json }) => {
    let m = UPLOAD.exec(path);
    if (m) {
      if (method !== "POST") return json(res, 405, { error: "use POST" });
      if (!deps.owns(m[1]!, m[2]!)) {
        req.resume();
        return json(res, 404, { error: "no such conversation for this bot" });
      }
      const rawType = req.headers["content-type"];
      const mime = (Array.isArray(rawType) ? rawType[0] : rawType)?.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!deps.accepts(mime)) {
        req.resume();
        return json(res, 400, { error: "content-type must be image/png, image/jpeg, image/gif or image/webp" });
      }
      const chunks: Buffer[] = [];
      let received = 0;
      for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
        received += chunk.byteLength;
        if (received > deps.maxBytes) {
          req.resume();
          return json(res, 413, { error: `image exceeds ${deps.maxBytes} bytes` });
        }
        chunks.push(chunk);
      }
      const saved = await deps.save(Buffer.concat(chunks), mime);
      return json(res, 201, saved);
    }
    m = LIST.exec(path) ?? ONE.exec(path);
    if (!m) return PASS;
    if (method !== "GET") return json(res, 405, { error: "use GET" });
    const messages = deps.messages(m[1]!);
    if (!messages) return json(res, 404, { error: "no such conversation" });
    const images = new Map<string, ThreadImage & { messageId: string }>();
    for (const message of messages) {
      for (const entry of messageImages(message)) if (!images.has(entry.id)) images.set(entry.id, { ...entry, messageId: message.id });
    }
    if (!m[2]) {
      const listed = [...images.values()].flatMap((entry) => {
        const size = deps.size(entry.id);
        return size === null ? [] : [{ ...entry, size }];
      });
      return json(res, 200, { images: listed });
    }
    const wanted = images.get(m[2]);
    const stored = wanted ? deps.read(wanted.id) : null;
    if (!wanted || !stored) return json(res, 404, { error: "no such image in this conversation" });
    if (url.searchParams.get("encoding") === "base64") {
      return json(res, 200, { id: wanted.id, name: wanted.name, mime: stored.mime, size: stored.bytes.byteLength, data_base64: stored.bytes.toString("base64") });
    }
    res.writeHead(200, {
      "content-type": stored.mime,
      "content-length": String(stored.bytes.byteLength),
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    });
    res.end(stored.bytes);
  };
}
