import { Sparkles } from "lucide-react";

import { t } from "@/lib/i18n";
import type { Message } from "@/state/store";

/** The name of the connected assistant (Claude Code) that sent a user line,
 * or null when the person typed it. server/connected-assistants.ts stamps
 * these as sender.id "assistant:<id>". */
export function assistantSenderName(message: Pick<Message, "role" | "sender">): string | null {
  return message.role === "user" && message.sender?.id?.startsWith("assistant:") ? message.sender.name : null;
}

/** Above a user bubble an assistant sent, so it never reads as the person's own words. */
export function AssistantSenderLabel({ message }: { message: Pick<Message, "role" | "sender"> }) {
  const name = assistantSenderName(message);
  if (!name) return null;
  return (
    <div className="mb-1 flex items-center gap-1.5 pr-0.5" data-testid="assistant-sender-label">
      <Sparkles size={12} className="text-accent" aria-hidden />
      <span className="text-[11px] font-medium text-ink-secondary">{name}</span>
      <span className="text-[11px] text-ink-secondary/70">· {t("chat.assistant.onBehalf")}</span>
    </div>
  );
}
