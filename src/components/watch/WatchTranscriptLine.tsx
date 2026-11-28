import { useEffect, useRef, useState, type RefObject } from "react";

import type { LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";
import type { WatchPlayerHandle } from "./WatchPlayer";
import { WatchTranscript, type TranscriptNotice, type TranscriptView } from "./watch-transcript";

/** Remembers, in this browser only, that the first-use note was read. */
const FIRST_USE_KEY = "atomic.watchAlong.audioNoticeSeen";

async function postJson(path: string, body: unknown) {
  const response = await fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: response.status, body: await response.json().catch(() => ({})) as Record<string, unknown> };
}

/** The thread's transcript source, and on-device speech while it is in use. */
export function useWatchTranscript(botId: string, threadId: string | null, player: RefObject<WatchPlayerHandle | null>) {
  const [view, setView] = useState<TranscriptView>({ source: "loading", notice: null });
  const current = useRef<WatchTranscript | null>(null);
  useEffect(() => {
    if (!threadId) return;
    const transcript = new WatchTranscript({ botId, threadId }, {
      bridge: window.ogb,
      post: postJson,
      player: () => player.current,
      now: Date.now,
      every: (ms, run) => {
        const id = window.setInterval(run, ms);
        return () => window.clearInterval(id);
      },
      firstUseSeen: () => {
        try { return window.localStorage.getItem(FIRST_USE_KEY) === "1"; } catch { return false; }
      },
      markFirstUseSeen: () => {
        try { window.localStorage.setItem(FIRST_USE_KEY, "1"); } catch { /* private window: ask again next time */ }
      },
      onChange: setView,
    });
    current.current = transcript;
    setView(transcript.current());
    void transcript.open();
    return () => {
      transcript.close();
      current.current = null;
    };
  }, [botId, threadId, player]);
  return {
    view,
    listen: () => void current.current?.listen(),
    retry: () => void current.current?.retry(),
  };
}

const SOURCE_KEYS: Record<TranscriptView["source"], LocaleKey> = {
  loading: "watch.transcript.loading",
  failed: "watch.transcript.failed",
  "owned-captions": "watch.transcript.owned-captions",
  "public-transcript": "watch.transcript.public-transcript",
  "on-device": "watch.transcript.on-device",
  pasted: "watch.transcript.pasted",
  none: "watch.transcript.none",
};

const NOTICE_KEYS: Record<Exclude<TranscriptNotice, null>, LocaleKey> = {
  "first-use": "watch.audio.firstUse",
  "not-hearing": "watch.audio.notHearing",
  "model-missing": "watch.audio.modelMissing",
  stopped: "watch.audio.stopped",
  "switched-off": "watch.audio.switchedOff",
};

/** The source line under the player, and what to do when speech needs the
 * person (the first-use note, permission, a missing model). */
export function WatchTranscriptLine({ view, onListen, onRetry }: { view: TranscriptView; onListen(): void; onRetry(): void }) {
  const { dispatch } = useStore();
  const button = "rounded-md bg-control px-2 py-0.5 text-[12px] font-medium text-ink hover:brightness-110";
  return (
    <div className="mt-2 text-center text-[12px] text-ink-secondary">
      <p>{t(SOURCE_KEYS[view.source])}</p>
      {view.notice && (
        <div role="status" className="mx-auto mt-1 max-w-[60ch] space-y-1.5">
          <p>{t(NOTICE_KEYS[view.notice])}</p>
          <div className="flex justify-center gap-2">
            {view.notice === "first-use" && <button type="button" className={button} onClick={onListen}>{t("watch.audio.allow")}</button>}
            {view.notice === "not-hearing" && (
              <>
                <button type="button" className={button} onClick={() => void window.ogb?.watchAudioOpenPrivacy?.()}>{t("watch.audio.openPrivacy")}</button>
                <button type="button" className={button} onClick={onRetry}>{t("watch.audio.retry")}</button>
              </>
            )}
            {view.notice === "model-missing" && (
              <button type="button" className={button} onClick={() => dispatch({ type: "toggleAppSettings", open: true, section: "dictation" })}>
                {t("watch.audio.openDictation")}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
