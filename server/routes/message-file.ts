// One message-scoped file capability, shared by desktop and paired mobile clients.
import type { Store } from "../store.ts";
import type { RequestAuth } from "../request-auth.ts";
import { messageAttachmentName, messageFileDisposition, messageFileDownloadName, messageFileRoots,
  messageImageTargetAt, messageReferencesFile, openMessageFile, type MessageFileAccess } from "../message-file.ts";
import { PASS, type RouteHandler } from "./table.ts";

export function createMessageFileRoutes({ store, attachments: ATTACHMENTS_DIR, workspaceDir, access }: {
  store: Store;
  attachments: string;
  workspaceDir: (botId: string) => string;
  access: (senderId: string | undefined, auth: RequestAuth) => MessageFileAccess;
}): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    const m = path.match(/^\/api\/threads\/([\w-]+)\/messages\/([\w-]+)\/file$/);
    const streamsMessageImage = Boolean(
      m && method === "GET" && url.searchParams.get("preview") === "1",
    );
    if (m && (method === "POST" || streamsMessageImage)) {
      if (method === "POST" && !String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
        return json(res, 415, { error: "content-type must be application/json" });
      }
      const threadId = m[1]!;
      const directBot = store.botByThread(threadId);
      const group = directBot ? undefined : store.groupByThread(threadId);
      if (!directBot && !group) return json(res, 404, { error: "no such conversation" });

      const message = store.messagesFor(threadId).find((candidate) => candidate.id === m![2]);
      if (!message) return json(res, 404, { error: "no such message" });
      if (message.kind !== "text") {
        return json(res, 403, { error: "that message does not share this file" });
      }
      const body = method === "POST" ? await readBody(req) : null;
      const rawReference = streamsMessageImage ? url.searchParams.get("ref") : null;
      if (streamsMessageImage && (!rawReference || !/^\d+$/.test(rawReference))) {
        return json(res, 400, { error: "ref must identify a rendered image" });
      }
      const href = method === "POST"
        ? (typeof body?.path === "string" ? body.path : "")
        : messageImageTargetAt(message.text ?? "", Number(rawReference));
      if (!href) return json(res, 400, { error: "path is required" });

      // Generated image paths are durable capabilities on this exact message.
      // They do not grant access to arbitrary workspace files or Markdown refs.
      const generatedImage = method === "POST" && message.role === "bot" &&
        message.attachments?.some((attachment) => attachment.kind === "image" && attachment.path === href) === true;
      let roots: string[];
      let downloadName: string | undefined;
      if (generatedImage) {
        roots = [ATTACHMENTS_DIR];
      } else if (message.role === "user") {
        downloadName = messageAttachmentName(message.text ?? "", href) ?? undefined;
        if (!downloadName) {
          return json(res, 403, { error: "that message does not share this file" });
        }
        roots = [ATTACHMENTS_DIR];
      } else {
        if (!messageReferencesFile(message.text ?? "", href)) {
          return json(res, 403, { error: "that bot message does not link to this file" });
        }
        const senderId = directBot?.id ?? message.from?.botId;
        // The persisted bot-role message is the author record. Membership is
        // intentionally not consulted: removing a bot must not break files it
        // already shared in channel history.
        if (!senderId) {
          return json(res, 403, { error: "the file's bot author could not be verified" });
        }
        let pinnedCwd: string | null | undefined;
        let configuredCwd: string | undefined;
        if (directBot) {
          pinnedCwd = store.taskByThread(directBot.id, threadId)?.cwd;
          configuredCwd = directBot.cwd;
        } else if (group) {
          const task = store.groupTaskByThread(group.id, threadId);
          pinnedCwd = task ? task.pinnedCwd : group.threadId === threadId ? group.pinnedCwd : undefined;
          configuredCwd = group.cwd;
        }

        roots = messageFileRoots({
          senderWorkspace: workspaceDir(senderId),
          attachments: ATTACHMENTS_DIR,
          pinnedCwd,
          configuredCwd,
        });
      }

      const file = await openMessageFile(href, roots, message.role === "bot" && !generatedImage
        ? access(directBot?.id ?? message.from?.botId, auth) : {});
      if ((streamsMessageImage || generatedImage) && !file.mime.startsWith("image/")) {
        await file.handle.close();
        return json(res, 415, { error: "only images can be previewed here" });
      }
      res.writeHead(200, {
        "content-type": file.mime,
        "content-length": String(file.bytes),
        ...(streamsMessageImage
          ? { "content-disposition": "inline" }
          : { "content-disposition": messageFileDisposition(messageFileDownloadName(downloadName, file.name)) }),
        "cache-control": streamsMessageImage ? "private, max-age=3600" : "private, no-store",
        "cdn-cache-control": "no-store",
        "cloudflare-cdn-cache-control": "no-store",
        pragma: "no-cache",
        vary: "Authorization",
        "x-content-type-options": "nosniff",
        ...(streamsMessageImage
          ? {
              "cross-origin-resource-policy": "same-origin",
              "referrer-policy": "no-referrer",
            }
          : {}),
      });
      if (file.bytes === 0) {
        await file.handle.close();
        res.end();
        return;
      }
      const stream = file.handle.createReadStream({ start: 0, end: file.bytes - 1, autoClose: true });
      stream.on("error", () => res.destroy());
      res.on("close", () => stream.destroy());
      stream.pipe(res);
      return;
    }

    return PASS;
  };
}
