/** The one-line excerpt the sidebar's conversation list shows under a
 * thread that is not open. Derived from the newest text message on the
 * server (and bumped locally as messages arrive), so every thread in the
 * list can say what was last said without loading its transcript. */

export type ThreadPreviewRole = "bot" | "user";

/** Long enough for a line and a half in the widest sidebar. */
export const THREAD_PREVIEW_MAX_CHARS = 140;

export interface ThreadPreview {
  lastPreview: string;
  lastRole: ThreadPreviewRole;
}

type PreviewSource = { role?: string; kind?: string; text?: string | null };

/** Whitespace collapsed, trimmed, and cut at a code point boundary. */
export function clipThreadPreview(text: string, max = THREAD_PREVIEW_MAX_CHARS): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  if (chars.length <= max) return flat;
  return `${chars.slice(0, max - 1).join("").trimEnd()}…`;
}

/** Only a person's or a bot's own text counts. Tool activity, cards, screen
 * frames and harness receipts are status, not something anyone said. */
export function threadPreviewOf(message: PreviewSource): ThreadPreview | null {
  if (message.kind !== "text") return null;
  if (message.role !== "bot" && message.role !== "user") return null;
  const lastPreview = clipThreadPreview(message.text ?? "");
  if (!lastPreview) return null;
  return { lastPreview, lastRole: message.role };
}

/** The newest previewable message of a transcript. Ties keep the later
 * entry, matching append order. */
export function latestThreadPreview(messages: ReadonlyArray<PreviewSource & { at: number }>): ThreadPreview | null {
  let best: { at: number; preview: ThreadPreview } | null = null;
  for (const message of messages) {
    const preview = threadPreviewOf(message);
    if (!preview) continue;
    if (!best || message.at >= best.at) best = { at: message.at, preview };
  }
  return best?.preview ?? null;
}
