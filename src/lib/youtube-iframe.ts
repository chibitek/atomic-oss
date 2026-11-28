// Loads the official YouTube IFrame Player API once and wraps the parts
// Watch-Along uses (spec "Tech stack", "YouTube terms"). The player is the
// official embedded one from youtube-nocookie.com with its own controls and
// branding left visible. The page is Atomic's renderer on http://127.0.0.1,
// which sends the referrer YouTube needs; a no-referrer policy here would
// bring back player error 153 (m0-spike.md, item a).
import type { WatchVideoRef } from "../../shared/watch-along.ts";

export const IFRAME_API_URL = "https://www.youtube.com/iframe_api";
export const PLAYER_HOST = "https://www.youtube-nocookie.com";

/** IFrame API player states. */
export const PlayerState = { unstarted: -1, ended: 0, playing: 1, paused: 2, buffering: 3, cued: 5 } as const;

export interface YouTubePlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getPlaybackRate(): number;
  getDuration(): number;
  destroy(): void;
}

export interface PlayerEvents {
  onReady?(): void;
  onStateChange?(state: number): void;
  onPlaybackRateChange?(rate: number): void;
  onError?(code: number): void;
}

export interface PlayerOptions {
  host: string;
  videoId: string;
  width: string;
  height: string;
  playerVars: Record<string, string | number>;
  events: {
    onReady(): void;
    onStateChange(event: { data: number }): void;
    onPlaybackRateChange(event: { data: number }): void;
    onError(event: { data: number }): void;
  };
}

export interface YouTubeNamespace {
  Player: new (element: HTMLElement, options: PlayerOptions) => YouTubePlayer;
}

type ApiWindow = { YT?: Partial<YouTubeNamespace>; onYouTubeIframeAPIReady?: () => void };
type ApiDocument = Pick<Document, "createElement" | "head">;

let loading: Promise<YouTubeNamespace> | null = null;

/** Insert the API script once and resolve when YouTube calls back. Once it
 * has loaded, `YT.Player` answers directly; a failed load lets the next open
 * try again. */
export function loadIframeApi(win: ApiWindow = window as unknown as ApiWindow, doc: ApiDocument = document): Promise<YouTubeNamespace> {
  if (win.YT?.Player) return Promise.resolve(win.YT as YouTubeNamespace);
  if (loading) return loading;
  loading = new Promise<YouTubeNamespace>((resolve, reject) => {
    const previous = win.onYouTubeIframeAPIReady;
    win.onYouTubeIframeAPIReady = () => {
      previous?.();
      if (win.YT?.Player) resolve(win.YT as YouTubeNamespace);
      else reject(new Error("The YouTube player did not load."));
    };
    const script = doc.createElement("script");
    script.src = IFRAME_API_URL;
    script.async = true;
    script.onerror = () => reject(new Error("The YouTube player could not be reached."));
    doc.head.appendChild(script);
  });
  const pending = loading;
  pending.then(
    () => { loading = null; },
    () => { loading = null; },
  );
  return pending;
}

/** Player options for one video. `origin` is the page origin, which the
 * IFrame API checks its messages against. */
export function playerOptions(video: WatchVideoRef, origin: string, events: PlayerEvents): PlayerOptions {
  return {
    host: PLAYER_HOST,
    videoId: video.videoId,
    width: "100%",
    height: "100%",
    playerVars: { start: video.startS, playsinline: 1, rel: 0, enablejsapi: 1, origin },
    events: {
      onReady: () => events.onReady?.(),
      onStateChange: (event) => events.onStateChange?.(event.data),
      onPlaybackRateChange: (event) => events.onPlaybackRateChange?.(event.data),
      onError: (event) => events.onError?.(event.data),
    },
  };
}

const PLAYER_ERRORS: Record<number, string> = {
  2: "YouTube did not accept this video link.",
  5: "The player could not play this video here.",
  100: "This video was removed or is private.",
  101: "The owner of this video does not allow it to play inside other apps.",
  150: "The owner of this video does not allow it to play inside other apps.",
  153: "The player could not confirm where it is running, so YouTube refused to play it.",
};

/** One sentence for a player error code. */
export function playerErrorMessage(code: number): string {
  return PLAYER_ERRORS[code] ?? "The YouTube player stopped with an error.";
}
