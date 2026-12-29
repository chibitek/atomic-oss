// The popup's conversation: it sends a capture to one bot through this computer's own server and watches for the reply.
import { randomUUID } from "node:crypto";

const POLL_MS = 1_000;
const MAX_POLL_MS = 15 * 60_000;
const REPLY_LIMIT = 20_000;
const pause = (ms, signal) => new Promise(resolve => {
  const timer = setTimeout(resolve, ms);
  signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
});

/** What the bot has said since the person's message `after`, and whether it waits on them. */
export function replySince(messages, after) {
  const from = messages.findIndex(message => message.id === after);
  if (from === -1) return { text: "", waiting: false };
  const later = messages.slice(from + 1).filter(message => message.role === "bot");
  const said = later.filter(message => message.kind === "text" && typeof message.text === "string" && message.text.trim()).map(message => message.text.trim());
  return {
    text: said.join("\n\n").slice(0, REPLY_LIMIT),
    waiting: later.some(message => (message.kind === "options" && message.card && !message.card.answered && !message.card.dismissed) || message.kind === "secret"),
  };
}

/** `request(route, init)`: a fetch of this computer's server as its owner. */
export function createPointChat({ request, onReply, wait = pause, now = Date.now }) {
  let watching = null;

  async function json(route, init) {
    const response = await request(route, init);
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : `the server answered ${response.status}`);
    return body;
  }

  async function attach(bytes) {
    const saved = await json(`/api/attachments?uploadId=${randomUUID()}`, { method: "POST", headers: { "content-type": "image/jpeg" }, body: bytes });
    // Atomic's own store names it: nothing here comes from the screen.
    if (typeof saved?.path !== "string" || /["<>\r\n]/.test(saved.path)) throw new Error("the picture was not saved");
    return `<attached-image path="${saved.path.replaceAll("&", "&amp;")}" name="screen.jpg" />`;
  }

  async function watch(botId, threadId, messageId, signal) {
    const until = now() + MAX_POLL_MS;
    let last = "", quiet = 0;
    while (!signal.aborted && now() < until) {
      await wait(POLL_MS, signal);
      if (signal.aborted) return;
      try {
        const [page, list] = await Promise.all([
          json(`/api/threads/${encodeURIComponent(threadId)}/messages?limit=60`, { signal }),
          json("/api/bots?messages=0", { signal }),
        ]);
        const reply = replySince(page.messages ?? [], messageId);
        const busy = list.bots?.find(bot => bot.id === botId)?.busy === true;
        // The bot is briefly not busy before its turn starts: two quiet looks end it.
        quiet = busy ? 0 : quiet + 1;
        const done = quiet >= 2 && (Boolean(reply.text) || quiet >= 5);
        const state = JSON.stringify([reply, done]);
        if (signal.aborted) return;
        if (state !== last) onReply({ ...reply, busy: !done });
        last = state;
        if (done) return;
      } catch (error) {
        if (signal.aborted) return;
        if (++quiet >= 10) { onReply({ text: "", waiting: false, busy: false, error: String(error?.message ?? error) }); return; }
      }
    }
    if (!signal.aborted) onReply({ text: "", waiting: true, busy: false });
  }

  return {
    /** Sends to the bot's open conversation and returns it. */
    async send({ botId, text, captures }) {
      watching?.abort();
      watching = null;
      const parts = [text.trim()];
      for (const capture of captures) {
        parts.push(capture.text);
        if (capture.bytes) parts.push(await attach(capture.bytes));
      }
      const receipt = await json(`/api/bots/${encodeURIComponent(botId)}/messages`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: parts.filter(Boolean).join("\n\n"), sendId: randomUUID() }),
      });
      const threadId = receipt?.threadId;
      if (receipt?.queued || !receipt?.message?.id || !threadId) return { threadId: threadId ?? null, queued: true };
      const controller = new AbortController();
      watching = controller;
      void watch(botId, threadId, receipt.message.id, controller.signal);
      return { threadId, queued: false };
    },
    stop() {
      watching?.abort();
      watching = null;
    },
  };
}
