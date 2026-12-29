import { useEffect } from "react";
import { createPortal } from "react-dom";
import { t } from "@/lib/i18n";

const SHOWN_MS = 6000;

/** A message with Undo, kept for a few seconds. Give each message its own `key` so a newer one starts its own time. */
export function UndoToast({ text, onUndo, onDone }: { text: string; onUndo: () => void; onDone: () => void }) {
  useEffect(() => {
    const timer = window.setTimeout(onDone, SHOWN_MS);
    return () => window.clearTimeout(timer);
  }, [onDone]);
  return createPortal(
    <div role="status" className="fixed bottom-4 left-1/2 z-[60] flex max-w-[380px] -translate-x-1/2 items-center gap-3 rounded-xl border border-hairline/50 bg-card px-3.5 py-2.5 text-[13px] text-ink shadow-xl">
      <span className="line-clamp-2 min-w-0">{text}</span>
      <button type="button" onClick={() => { onUndo(); onDone(); }} className="shrink-0 rounded-md px-1.5 py-0.5 font-medium text-accent hover:bg-control">{t("common.undo")}</button>
    </div>,
    document.body,
  );
}
