import { useEffect, useState } from "react";

import { t } from "@/lib/i18n";
import { parseYouTubeUrl } from "@/lib/youtube-url";
import { useStore } from "@/state/store";
import { startWatchAlong, useWatchAlongAccess } from "./start-watch";

const OPEN_EVENT = "atomic:watch-along-open";

/** Open the "Watch a video" dialog from anywhere, with a link if there is one. */
export function openWatchVideoDialog(link = ""): void {
  window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: link }));
}

/** Paste a YouTube link and open it as a Watch-Along thread. Mounted once
 * in the app; opened by the sidebar compose menu and the command palette. */
export function WatchVideoDialog() {
  const { dispatch } = useStore();
  const access = useWatchAlongAccess();
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onOpen = (event: Event) => {
      setLink(typeof (event as CustomEvent).detail === "string" ? (event as CustomEvent<string>).detail : "");
      setError(null);
      setOpen(true);
    };
    window.addEventListener(OPEN_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_EVENT, onOpen);
  }, []);

  if (!open || !access) return null;
  const close = () => {
    setOpen(false);
    setBusy(false);
  };
  const submit = async () => {
    const parsed = parseYouTubeUrl(link);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setBusy(true);
    try {
      await startWatchAlong(dispatch, { videoId: parsed.videoId, startS: parsed.startS });
      close();
    } catch (failure) {
      setBusy(false);
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[14vh]"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="watch-video-title"
        className="w-full max-w-[480px] rounded-xl border border-hairline/50 bg-card p-4 shadow-2xl shadow-black/60"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 id="watch-video-title" className="text-[15px] font-medium text-ink">{t("watch.entry.title")}</h2>
        <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{t("watch.entry.subtitle")}</p>
        <input
          autoFocus
          value={link}
          onChange={(event) => {
            setLink(event.target.value);
            setError(null);
          }}
          placeholder={t("watch.entry.placeholder")}
          aria-label={t("watch.entry.placeholder")}
          aria-invalid={error ? true : undefined}
          className="mt-3 w-full rounded-lg bg-raised/70 px-3 py-2 text-[14px] text-ink placeholder:text-ink-secondary focus:outline-none focus:ring-1 focus:ring-accent/60"
        />
        {error && <p role="alert" className="mt-2 text-[12.5px] text-danger">{error}</p>}
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={close} className="rounded-lg px-3 py-1.5 text-[13px] text-ink-secondary hover:bg-raised/70">{t("watch.entry.cancel")}</button>
          <button type="submit" disabled={busy || !link.trim()} className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50">
            {t("watch.entry.start")}
          </button>
        </div>
      </form>
    </div>
  );
}
