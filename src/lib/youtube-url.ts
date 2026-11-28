// Turns a pasted YouTube link into a video id and a start time for
// Watch-Along (spec success criterion 1). Plain URL parsing; anything that is
// not a single YouTube video is refused with one sentence.
import { isYouTubeVideoId, MAX_START_S } from "../../shared/watch-along.ts";

export type YouTubeLink =
  | { ok: true; videoId: string; startS: number; playlistId?: string }
  | { ok: false; error: string };

export const NOT_A_VIDEO_LINK = "That is not a YouTube video link, so Watch-Along cannot open it.";
export const PLAYLIST_ONLY_LINK = "That is a playlist link, so open one video from it and paste that link instead.";

const WATCH_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "youtube-nocookie.com", "www.youtube-nocookie.com"]);
const SHORT_HOSTS = new Set(["youtu.be", "www.youtu.be"]);
/** Path prefixes whose next segment is the video id. */
const ID_PATHS = new Set(["live", "embed", "shorts", "v", "e"]);
const PLAYLIST_ID = /^[A-Za-z0-9_-]{2,64}$/;

/** Seconds from `90`, `90s`, `1m30s` or `1h2m3s`; null when it is none of those. */
export function parseStartTime(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const value = raw.trim().toLowerCase();
  if (/^\d+$/.test(value)) return Number(value);
  const match = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!match || !value) return null;
  const [, h = "0", m = "0", s = "0"] = match;
  return Number(h) * 3600 + Number(m) * 60 + Number(s);
}

function toUrl(input: string): URL | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function videoIdFrom(url: URL, host: string): string | null {
  const segments = url.pathname.split("/").filter(Boolean);
  if (SHORT_HOSTS.has(host)) return segments[0] ?? null;
  if (segments[0] === "watch") return url.searchParams.get("v") ?? segments[1] ?? null;
  if (segments.length >= 2 && ID_PATHS.has(segments[0])) return segments[1];
  return null;
}

export function parseYouTubeUrl(input: string): YouTubeLink {
  const url = toUrl(input);
  if (!url || url.username || url.password) return { ok: false, error: NOT_A_VIDEO_LINK };
  const host = url.hostname.toLowerCase();
  if (!WATCH_HOSTS.has(host) && !SHORT_HOSTS.has(host)) return { ok: false, error: NOT_A_VIDEO_LINK };
  const list = url.searchParams.get("list");
  const playlistId = list && PLAYLIST_ID.test(list) ? list : undefined;
  const videoId = videoIdFrom(url, host);
  if (!isYouTubeVideoId(videoId)) return { ok: false, error: playlistId ? PLAYLIST_ONLY_LINK : NOT_A_VIDEO_LINK };
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const startS = [url.searchParams.get("t"), url.searchParams.get("start"), url.searchParams.get("time_continue"), hash.get("t")]
    .map(parseStartTime)
    .find((value): value is number => value !== null && value <= MAX_START_S) ?? 0;
  return { ok: true, videoId, startS, ...(playlistId ? { playlistId } : {}) };
}
