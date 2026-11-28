import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";

import { formatVideoTime, type WatchLiveState } from "../../../shared/watch-along";
import { api, useStore, visibleMessages, type Bot, type Message, type Task } from "@/state/store";
import { t } from "@/lib/i18n";
import { PlayerState } from "@/lib/youtube-iframe";
import type { LocaleKey } from "@/locales";
import { DEFAULT_WATCH_LENS, type WatchLens } from "../../../shared/watch-along";
import { ChatView, type FeedOptions } from "../ChatView";
import type { ComposerWatch } from "../Composer";
import { WatchLead, WatchStatus } from "./WatchFeed";
import { WatchPlayer, type WatchPlayerHandle } from "./WatchPlayer";
import { useWatchTranscript, WatchTranscriptLine } from "./WatchTranscriptLine";
import { answerLanded, hiddenInWatchFeed, latestShownComment } from "./watch-feed";

const LENS_KEYS: Record<WatchLens, LocaleKey> = { learner: "watch.lens.learner" };

/** The Watch-Along thread for a bot's current task, or null when the current
 * task is an ordinary chat. */
export function watchTask(bot: Bot): (Task & Required<Pick<Task, "watch">>) | null {
  const task = bot.tasks?.find((candidate) => candidate.threadId === bot.threadId);
  return task?.kind === "watch" && task.watch ? (task as Task & Required<Pick<Task, "watch">>) : null;
}

/** How often the playhead is reported while the video plays. */
const REPORT_MS = 1_000;

/** Reports the playhead to the server once a second while the video plays
 * (and once when it stops), and keeps the live state it answers with. */
function useWatchSession(botId: string, threadId: string | undefined, player: RefObject<WatchPlayerHandle | null>) {
  const [live, setLive] = useState<WatchLiveState | null>(null);
  const playback = useRef({ playing: false, rate: 1, reportedPlaying: false });

  const report = useCallback(() => {
    const handle = player.current;
    const now = playback.current;
    if (!threadId || !handle || (!now.playing && !now.reportedPlaying)) return;
    now.reportedPlaying = now.playing;
    void api<WatchLiveState>("/api/watch-along/playback", {
      method: "POST",
      body: JSON.stringify({ botId, threadId, positionMs: Math.round(handle.currentTime() * 1000), rate: now.rate, playing: now.playing }),
    }).then(setLive).catch(() => {});
  }, [botId, threadId, player]);

  useEffect(() => {
    if (!threadId) return;
    let cancelled = false;
    void api<WatchLiveState>(`/api/watch-along/state?botId=${encodeURIComponent(botId)}&threadId=${encodeURIComponent(threadId)}`)
      .then((state) => { if (!cancelled) setLive(state); })
      .catch(() => {});
    const timer = setInterval(report, REPORT_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [botId, threadId, report]);

  /** The video ended or the person pressed Wrap up: the summary starts once. */
  const end = useCallback(() => {
    const handle = player.current;
    if (!threadId || !handle) return;
    void api<WatchLiveState>("/api/watch-along/end", {
      method: "POST",
      body: JSON.stringify({ botId, threadId, atMs: Math.round(handle.currentTime() * 1000) }),
    }).then(setLive).catch(() => {});
  }, [botId, threadId, player]);
  const onStateChange = useCallback((state: number) => {
    playback.current.playing = state === PlayerState.playing;
    report();
    if (state === PlayerState.ended) end();
  }, [report, end]);
  const onRateChange = useCallback((rate: number) => {
    playback.current.rate = rate;
  }, []);
  return { live, onStateChange, onRateChange, end };
}

/** Pause and ask (spec, "UX layout"): typing pauses the video, Esc clears
 * and resumes, and a question goes with the paused second and the frame on
 * screen. The video resumes when the answer lands. */
function usePauseAndAsk(bot: Bot, threadId: string | undefined, player: RefObject<WatchPlayerHandle | null>, playing: () => boolean) {
  const { dispatch } = useStore();
  const pausedForAsk = useRef(false);
  const [waiting, setWaiting] = useState<string | null>(null);

  useEffect(() => {
    if (!waiting || !answerLanded(visibleMessages(bot), waiting, Boolean(bot.busy))) return;
    setWaiting(null);
    if (pausedForAsk.current) player.current?.play();
    pausedForAsk.current = false;
  }, [bot, waiting, player]);

  return useMemo<ComposerWatch>(() => ({
    onTyping: () => {
      if (!playing()) return;
      player.current?.pause();
      pausedForAsk.current = true;
    },
    onEscape: () => {
      if (pausedForAsk.current && !waiting) player.current?.play();
      pausedForAsk.current = false;
    },
    send: (text, restore) => {
      const handle = player.current;
      if (!threadId || !handle) return restore();
      if (playing()) {
        handle.pause();
        pausedForAsk.current = true;
      }
      const atMs = Math.round(handle.currentTime() * 1000);
      void handle.captureFrame()
        .catch(() => null)
        .then((frame) => api<{ messageId: string }>("/api/watch-along/ask", {
          method: "POST",
          body: JSON.stringify({ botId: bot.id, threadId, text, atMs, frame: frame?.dataUrl ?? null }),
        }))
        .then(({ messageId }) => setWaiting(messageId))
        .catch((cause: unknown) => {
          restore();
          dispatch({ type: "error", message: cause instanceof Error ? cause.message : String(cause) });
        });
    },
  }), [bot.id, threadId, player, playing, waiting, dispatch]);
}

/** Three panels: the player on top, the thread's messages in the middle and
 * the composer at the bottom. The thread is an ordinary chat thread, so the
 * feed and composer are ChatView's own; Watch-Along adds the timestamps,
 * claim cards, status line and detection chips. */
export function WatchAlongView({ bot }: { bot: Bot }) {
  const task = watchTask(bot);
  const playerRef = useRef<WatchPlayerHandle>(null);
  const [playerError, setPlayerError] = useState<string | null>(null);
  const video = useMemo(() => (task ? { videoId: task.watch.videoId, startS: task.watch.startS } : null), [task?.watch.videoId, task?.watch.startS]);
  const transcript = useWatchTranscript(bot.id, task?.threadId ?? null, playerRef);
  const { live, onStateChange, onRateChange, end } = useWatchSession(bot.id, task?.threadId, playerRef);
  const isPlaying = useCallback(() => playerRef.current?.playing() ?? false, []);
  const composer = usePauseAndAsk(bot, task?.threadId, playerRef, isPlaying);
  const seek = useCallback((atMs: number) => playerRef.current?.seekTo(atMs / 1000), []);
  const feed = useMemo<FeedOptions>(() => ({
    hide: hiddenInWatchFeed,
    lead: (message: Message) => <WatchLead message={message} onSeek={seek} />,
    composer,
  }), [seek, composer]);
  const announced = useMemo(() => latestShownComment(visibleMessages(bot)), [bot]);
  if (!video) return <ChatView bot={bot} />;

  const stage = (
    <section aria-label={t("watch.player")} className="mx-5 mb-2 shrink-0">
      <div className="mx-auto aspect-video w-full max-w-[calc(34vh*16/9)] overflow-hidden rounded-lg bg-black">
        <WatchPlayer
          key={`${video.videoId}:${video.startS}`}
          ref={playerRef}
          video={video}
          onStateChange={(state) => {
            setPlayerError(null);
            onStateChange(state);
          }}
          onPlaybackRateChange={onRateChange}
          onError={(message) => setPlayerError(message)}
        />
      </div>
      <p className="mt-1.5 text-center text-[12px] text-ink-secondary">{t("watch.lens.label", { lens: t(LENS_KEYS[DEFAULT_WATCH_LENS]) })}</p>
      {playerError && <p role="alert" className="mt-2 text-center text-[13px] text-danger">{playerError}</p>}
      <WatchTranscriptLine view={transcript.view} onListen={transcript.listen} onRetry={transcript.retry} />
      {live && <WatchStatus state={live} onSeek={seek} onWrapUp={end} />}
      <div aria-live="polite" className="sr-only">
        {announced?.watch && t("watch.feed.announce", { time: formatVideoTime(announced.watch.atMs), text: announced.text ?? "" })}
      </div>
    </section>
  );
  return <ChatView bot={bot} stage={stage} feed={feed} />;
}
