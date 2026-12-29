import { useState } from "react";
import { Check, Copy, Download } from "lucide-react";
import { cn } from "@/lib/cn";
import { downloadMarkdownTranscript, formatReplyMarkdown, replyFilename } from "@/lib/export-transcript";
import { t } from "@/lib/i18n";
import { messageActionClass } from "./MessageActions";

/** Hover/focus-revealed copy control shared by user + bot bubbles. */
export function CopyButton({ text, className }: { text: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      onClick={() => {
        void navigator.clipboard?.writeText(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      aria-label={t("chat.copyMessage")}
      title={t("chat.copyMessage")}
      className={cn(
        "rounded-md p-1.5 text-ink-secondary opacity-0 transition-opacity hover:bg-raised hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100",
        className,
      )}
    >
      {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
    </button>
  );
}

/** Saves this one reply as a Markdown file. */
export function DownloadReplyButton({ text, author, at }: { text: string; author: string; at: number }) {
  return (
    <button
      type="button"
      onClick={() => downloadMarkdownTranscript(replyFilename(author, at), formatReplyMarkdown({ text, author, at }))}
      aria-label={t("chat.downloadReply")}
      title={t("chat.downloadReply")}
      className={messageActionClass}
    >
      <Download size={14} />
    </button>
  );
}
