import { X } from "lucide-react";
import { t } from "@/lib/i18n";

export function ComposerSpeechNotice({ text, pane, onDismiss }: {
  text: string;
  pane: "mic" | "speech" | null;
  onDismiss: () => void;
}) {
  return (
    <div className="pointer-events-auto mb-1 flex min-w-0 items-center gap-2 text-[12px] text-ink-secondary">
      <span role="status" title={text} className="min-w-0 truncate">{text}</span>
      {pane && window.ogb?.permOpenSettings && (
        <button type="button" onClick={() => void window.ogb?.permOpenSettings(pane)}
          className="shrink-0 underline underline-offset-2 hover:text-ink">
          {t("composer.dictation.openSettings")}
        </button>
      )}
      <button type="button" onClick={onDismiss} aria-label={t("common.close")}
        className="flex size-6 shrink-0 items-center justify-center rounded hover:bg-raised hover:text-ink">
        <X size={12} />
      </button>
    </div>
  );
}
