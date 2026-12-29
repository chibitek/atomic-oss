import { MousePointer2 } from "lucide-react";
import { t } from "@/lib/i18n";

/** On the person's message: what they pointed at with Show and tell. */
export function PointedChips({ labels }: { labels: readonly string[] }) {
  if (!labels.length) return null;
  return (
    <div className="mb-1 flex flex-wrap gap-1.5">
      {labels.map((label, index) => (
        <span key={index} title={t("chat.pointedAt", { label })} className="inline-flex max-w-full items-center gap-1 rounded-lg border border-hairline/40 px-2 py-0.5 text-[11.5px] text-ink-secondary">
          <MousePointer2 size={11} className="shrink-0" aria-hidden />
          <span className="truncate">{t("chat.pointedAt", { label })}</span>
        </span>
      ))}
    </div>
  );
}
