import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { HANDBOOK_URL } from "@/lib/app-links";

export function HandbookDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement;
    dialog.current?.showModal();
    return () => {
      dialog.current?.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
  if (!open) return null;
  return createPortal(
    <dialog ref={dialog} aria-label="Atomic handbook" onCancel={onClose} className="m-auto h-[90dvh] w-[90vw] max-w-none rounded-2xl border border-hairline bg-panel p-0 text-ink backdrop:bg-black/50">
      <div className="flex items-center justify-between gap-4 border-b border-hairline p-4">
        <h2 className="font-semibold">Atomic handbook</h2>
        <a href={HANDBOOK_URL} download="Atomic-Handbook.html" className="text-accent underline">Download HTML</a>
        <button type="button" autoFocus onClick={onClose} className="rounded-lg bg-raised px-4 py-2">Close</button>
      </div>
      <iframe title="Atomic handbook" src={HANDBOOK_URL} sandbox="allow-same-origin allow-popups" className="h-[calc(100%_-_73px)] w-full border-0" />
    </dialog>, document.body,
  );
}
