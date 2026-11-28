import { createServer } from "node:http";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { Store } from "./store.ts";
import { reactToMessage } from "./message-reactions.ts";
import { closeMessageDb } from "./message-db.ts";

describe("message reaction persistence", () => {
  it("saves complete sequences, rejects text, prevents forged actors and toggles after reload", async () => {
    const selection = () => ({ instanceId: "claude", model: "claude-sonnet-5" });
    const store = new Store(selection);
    const bot = store.createBot({ name: "Scout" });
    const message = store.appendMessage(bot.threadId, { role: "user", kind: "text", text: "Reaction test" });
    const server = createServer((req, res) => { void reactToMessage(store, req, res, bot.threadId, message.id); });
    server.listen(0, "127.0.0.1"); await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const send = (emoji: unknown) => fetch(`http://127.0.0.1:${address.port}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ emoji, by: "another-bot" }) });
    try {
      for (const bad of ["hello", "👍👍", null]) expect((await send(bad)).status).toBe(400);
      const family = "👨‍👩‍👧‍👦";
      const result = await send(family);
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({ message: { reactions: [{ emoji: family, by: "user" }] } });
      closeMessageDb();
      const restored = new Store(selection);
      expect(restored.messagesFor(bot.threadId).find(item => item.id === message.id)?.reactions).toEqual([{ emoji: family, by: "user" }]);
      expect(restored.toggleReaction(bot.threadId, message.id, family, "user")?.reactions).toBeUndefined();
    } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
