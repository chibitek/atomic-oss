export interface WebhookMessageView {
  task: string;
  payload?: string;
}

/** Convert the model-safe webhook prompt into the smaller view shown in chat.
 * The stored message stays untouched, preserving the trust boundary for model
 * context and follow-up turns. */
export function webhookMessageView(text: string): WebhookMessageView | null {
  const markers = [
    "AUTHENTICATED WEBHOOK TASK",
    "USER-CONFIGURED WEBHOOK INSTRUCTIONS",
    "DEFAULT WEBHOOK INSTRUCTIONS",
  ];
  let task = "";
  for (const marker of markers) {
    const match = text.match(new RegExp(`\\[${marker}\\]\\n([\\s\\S]*?)\\n\\[\\/${marker}\\]`));
    if (match?.[1]) {
      task = match[1].trim();
      break;
    }
  }

  const eventData = webhookEventData(text);
  if (!task || !eventData) return null;

  const splitAt = eventData.indexOf("\n\n");
  const payload = (splitAt >= 0 ? eventData.slice(splitAt + 2) : "").trim();
  return { task, payload: readablePayload(payload) || undefined };
}

/** The untrusted-data block of a webhook prompt. Newer prompts fence it with a
 * per-delivery code; the closing marker must carry the same one. */
export function webhookEventData(text: string): string | undefined {
  return text.match(/\[UNTRUSTED WEBHOOK EVENT DATA( [0-9a-f]{16})?\]\n([\s\S]*?)\n\[\/UNTRUSTED WEBHOOK EVENT DATA\1\]/)?.[2];
}

/** Plain-text bodies are stored JSON-encoded for the model; show them as sent. */
function readablePayload(payload: string): string {
  if (!payload.startsWith('"')) return payload;
  try {
    const decoded: unknown = JSON.parse(payload);
    return typeof decoded === "string" ? decoded.trim() : payload;
  } catch {
    return payload;
  }
}
