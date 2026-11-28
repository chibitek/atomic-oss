import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

import type { WatchVideoRef } from "../../../shared/watch-along";
import { loadIframeApi, playerErrorMessage, playerOptions, PlayerState, type YouTubePlayer } from "@/lib/youtube-iframe";

export interface WatchFrame {
  dataUrl: string;
  width: number;
  height: number;
}

export interface WatchPlayerHandle {
  play(): void;
  pause(): void;
  seekTo(seconds: number): void;
  /** Seconds into the video, or 0 before the player is ready. */
  currentTime(): number;
  /** Playback speed, 1 before the player is ready. */
  playbackRate(): number;
  /** True while the video is playing (not paused, buffering or ended). */
  playing(): boolean;
  /** The player area as a 768 px JPEG through the desktop bridge; null in a
   * browser or when the window gave an empty image. */
  captureFrame(): Promise<WatchFrame | null>;
}

interface WatchPlayerProps {
  video: WatchVideoRef;
  onStateChange?(state: number): void;
  onPlaybackRateChange?(rate: number): void;
  onError?(message: string, code: number): void;
}

/** The official embedded YouTube player. The IFrame API replaces a node it
 * is given, so that node is created here and never rendered by React. */
export const WatchPlayer = forwardRef<WatchPlayerHandle, WatchPlayerProps>(function WatchPlayer(
  { video, onStateChange, onPlaybackRateChange, onError },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<YouTubePlayer | null>(null);
  const readyRef = useRef(false);
  const stateRef = useRef<number>(PlayerState.unstarted);
  const handlers = useRef({ onStateChange, onPlaybackRateChange, onError });
  handlers.current = { onStateChange, onPlaybackRateChange, onError };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    const mount = document.createElement("div");
    host.replaceChildren(mount);
    loadIframeApi()
      .then((YT) => {
        if (cancelled) return;
        playerRef.current = new YT.Player(mount, playerOptions(video, window.location.origin, {
          onReady: () => { readyRef.current = true; },
          onStateChange: (state) => {
            stateRef.current = state;
            handlers.current.onStateChange?.(state);
          },
          onPlaybackRateChange: (rate) => handlers.current.onPlaybackRateChange?.(rate),
          onError: (code) => handlers.current.onError?.(playerErrorMessage(code), code),
        }));
      })
      .catch((error: unknown) => {
        if (!cancelled) handlers.current.onError?.(error instanceof Error ? error.message : String(error), -1);
      });
    return () => {
      cancelled = true;
      readyRef.current = false;
      stateRef.current = PlayerState.unstarted;
      try {
        playerRef.current?.destroy();
      } catch {
        // The iframe can already be gone when the view closes.
      }
      playerRef.current = null;
      host.replaceChildren();
    };
  }, [video.videoId, video.startS]);

  useImperativeHandle(ref, () => ({
    play: () => { if (readyRef.current) playerRef.current?.playVideo(); },
    pause: () => { if (readyRef.current) playerRef.current?.pauseVideo(); },
    seekTo: (seconds) => { if (readyRef.current) playerRef.current?.seekTo(Math.max(0, seconds), true); },
    currentTime: () => (readyRef.current ? playerRef.current?.getCurrentTime() ?? 0 : 0),
    playbackRate: () => (readyRef.current ? playerRef.current?.getPlaybackRate() ?? 1 : 1),
    playing: () => readyRef.current && stateRef.current === PlayerState.playing,
    captureFrame: async () => {
      const host = hostRef.current;
      const capture = window.ogb?.watchCaptureFrame;
      if (!host || !capture) return null;
      const { x, y, width, height } = host.getBoundingClientRect();
      return capture({ x, y, width, height });
    },
  }), []);

  return <div ref={hostRef} className="size-full [&>iframe]:size-full" />;
});
