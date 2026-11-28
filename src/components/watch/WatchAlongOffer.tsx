import { useState } from "react";
import { Clapperboard } from "lucide-react";

import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import { startWatchAlong, useWatchAlongAccess, watchLinkIn } from "./start-watch";

/** Under a composer whose draft is one YouTube video link: offer to watch it
 * along with Chibi instead of sending the link. */
export function WatchAlongOffer({ draft, onStarted }: { draft: string; onStarted(): void }) {
  const { dispatch } = useStore();
  const access = useWatchAlongAccess();
  const [busy, setBusy] = useState(false);
  const video = watchLinkIn(draft);
  if (!access || !video) return null;
  const start = async () => {
    setBusy(true);
    try {
      await startWatchAlong(dispatch, video);
      onStarted();
    } catch (failure) {
      dispatch({ type: "error", message: failure instanceof Error ? failure.message : String(failure) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-2 flex items-center gap-2 px-1 text-[12.5px] text-ink-secondary">
      <Clapperboard size={14} aria-hidden className="shrink-0" />
      <span className="min-w-0 flex-1">{t("watch.entry.offer")}</span>
      <button type="button" disabled={busy} onClick={() => void start()}
        className="shrink-0 rounded-md bg-control px-2 py-0.5 text-[12px] font-medium text-ink hover:brightness-110 disabled:opacity-50">
        {t("watch.entry.start")}
      </button>
    </div>
  );
}
