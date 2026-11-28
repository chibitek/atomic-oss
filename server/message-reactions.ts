import type { IncomingMessage, ServerResponse } from "node:http";
import { isReactionEmoji } from "../shared/emoji.ts";
import { json, readBody } from "./harness/http.ts";
import type { Store } from "./store.ts";

export async function reactToMessage(store: Pick<Store, "toggleReaction">, req: IncomingMessage, res: ServerResponse, threadId: string, messageId: string) {
  const body = await readBody(req);
  if (!isReactionEmoji(body.emoji)) return json(res, 400, { error: "Choose one emoji" });
  const message = store.toggleReaction(threadId, messageId, body.emoji, "user");
  if (!message) return json(res, 404, { error: "no such message" });
  return json(res, 200, { message });
}
