// The public transcript page provider (kill switch id `publicTranscript`).
//
// UNOFFICIAL SOURCE. This reads the transcript the YouTube watch page shows
// under "Show transcript", through the same endpoint the page itself calls.
// It is not a published API: it can change or break without notice, it can
// rate-limit or challenge automated traffic, and reading it from an app may
// fall outside YouTube's terms. It runs only behind its kill switch
// (transcript-sources.ts), only for a video the person opened, once per
// session. Erick approved it on Oct 7, 2026 with on-device speech as the
// fallback (spec, decision 1).
//
// Pure parsing plus an injected fetch, so every step is unit tested offline.
// No model calls.
import type { TranscriptProvider, TranscriptRequest, TranscriptResult, TranscriptSegment } from "./transcript-sources.ts";

export const YOUTUBE_ORIGIN = "https://www.youtube.com";
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;

/** Hosts this provider may request. Every caption track URL seen in M0 and in
 * the fixtures is on `www.youtube.com`, so a track pointing anywhere else is
 * refused rather than followed. */
export const ALLOWED_HOSTS: ReadonlySet<string> = new Set(["www.youtube.com"]);

/** Body caps. A watch page inlines `ytInitialData` and the player response
 * and usually runs to 1 or 2 MB, so 8 MiB leaves room for growth. The JSON
 * answers are smaller: the longest M0 video (116 min, 2,955 segments, about
 * 21,000 words) stays near 1 MB even as word-level json3, so 4 MiB covers
 * several hours of speech. */
export const MAX_PAGE_BYTES = 8 * 1024 * 1024;
export const MAX_JSON_BYTES = 4 * 1024 * 1024;
/** Per request. The slowest single call in M0 took under 1 s. */
export const REQUEST_TIMEOUT_MS = 15_000;

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  url: string;
  headers?: { get(name: string): string | null };
  /** Read with a byte cap when present; `text()` is the fallback. */
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<FetchResponseLike>;

export type PublicTranscriptFailure = "bad-video-id" | "aborted" | "timeout" | "network" | "too-large" | "challenged" | "http" | "page-shape" | "no-transcript";

/** Why one path gave nothing, for counts-only telemetry. */
export type PathFailure = "http" | "timeout" | "network" | "too-large" | "parse" | "shape" | "host";

export class PublicTranscriptError extends Error {
  readonly reason: PublicTranscriptFailure;
  /** Paths tried before giving up (status and segment count only). */
  readonly tried: ReadonlyArray<{ path: string; status: number | null; segments: number; failure?: PathFailure }>;
  constructor(reason: PublicTranscriptFailure, message: string, tried: PublicTranscriptError["tried"] = []) {
    super(message);
    this.name = "PublicTranscriptError";
    this.reason = reason;
    this.tried = tried;
  }
}

/** Fields the watch page carries that the transcript call needs. */
export interface WatchPageInfo {
  apiKey?: string;
  clientVersion?: string;
  transcriptParams?: string;
  captionTracks: Array<{ baseUrl: string; languageCode: string; kind?: string }>;
}

function decodeJsonString(raw: string): string {
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/** Pull the transcript inputs out of the watch page HTML with plain string
 * matching. Missing pieces are left undefined; the caller decides. */
export function parseWatchPage(html: string): WatchPageInfo {
  const pick = (pattern: RegExp) => {
    const match = pattern.exec(html);
    return match ? decodeJsonString(match[1]) : undefined;
  };
  let captionTracks: WatchPageInfo["captionTracks"] = [];
  const tracksBlock = /"captionTracks":(\[.*?\])\s*,\s*"audioTracks"/s.exec(html);
  if (tracksBlock) {
    try {
      captionTracks = toTracks(JSON.parse(tracksBlock[1]));
    } catch {
      // A changed page shape leaves the list empty; the transcript call can still work.
    }
  }
  return {
    apiKey: pick(/"INNERTUBE_API_KEY":"([^"]+)"/),
    clientVersion: pick(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) ?? pick(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/),
    transcriptParams: pick(/"getTranscriptEndpoint":\{"params":"([^"]+)"/),
    captionTracks,
  };
}

const runsText = (node: unknown): string => {
  const value = node as { simpleText?: unknown; runs?: unknown } | undefined;
  if (!value || typeof value !== "object") return "";
  if (typeof value.simpleText === "string") return value.simpleText;
  if (!Array.isArray(value.runs)) return "";
  return value.runs.map((run: { text?: unknown } | null) => (typeof run?.text === "string" ? run.text : "")).join("");
};

const clean = (text: string) => text.replace(/\s+/g, " ").trim();

/** Segments from the transcript panel response (`get_transcript`). Walks the
 * JSON for `transcriptSegmentRenderer` nodes, so small layout changes around
 * them do not break it. */
export function parseTranscriptPanel(json: unknown): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    const record = node as Record<string, unknown>;
    const segment = record.transcriptSegmentRenderer as { startMs?: string; endMs?: string; snippet?: unknown } | undefined;
    if (segment) {
      const startMs = Number(segment.startMs);
      const endMs = Number(segment.endMs);
      const text = clean(runsText(segment.snippet));
      if (Number.isFinite(startMs) && Number.isFinite(endMs) && endMs >= startMs && text) segments.push({ startMs, endMs, text });
      return;
    }
    for (const value of Object.values(record)) visit(value);
  };
  visit(json);
  return segments.sort((a, b) => a.startMs - b.startMs);
}

/** Segments from a caption track in `fmt=json3`. */
export function parseJson3(json: unknown): TranscriptSegment[] {
  const events = (json as { events?: unknown } | null)?.events;
  if (!Array.isArray(events)) return [];
  const segments: TranscriptSegment[] = [];
  for (const event of events as Array<{ tStartMs?: unknown; dDurationMs?: unknown; segs?: unknown } | null>) {
    if (!event || !Array.isArray(event.segs) || typeof event.tStartMs !== "number") continue;
    const text = clean(event.segs.map((seg: { utf8?: unknown } | null) => (typeof seg?.utf8 === "string" ? seg.utf8 : "")).join(""));
    if (!text) continue;
    segments.push({ startMs: event.tStartMs, endMs: event.tStartMs + (typeof event.dDurationMs === "number" ? event.dDurationMs : 0), text });
  }
  return segments;
}

/** True when Google answered with a captcha or consent page instead. */
export function isChallenge(finalUrl: string, body: string): boolean {
  return /google\.com\/sorry|consent\.youtube\.com|consent\.google\.com/.test(finalUrl) || /Sign in to confirm you(?:'|\\u0027)re not a bot/.test(body);
}

export interface PublicTranscriptOptions {
  fetch: FetchLike;
  userAgent?: string;
  /** The last path asks the player endpoint as YouTube's Android app
   * client. It is the only path that worked from a plain HTTP client in M0,
   * and it carries the most terms risk, so it has its own switch inside the
   * provider. Off unless set. A function is read just before the path runs,
   * so a switch flipped mid-session holds; the session passes
   * appClientEnabled from transcript-sources.ts. */
  allowAppClient?: boolean | (() => boolean);
  /** Per-request timeout; REQUEST_TIMEOUT_MS unless set. */
  timeoutMs?: number;
}

/** Android app client identity for the player endpoint (path 3). */
export const APP_CLIENT = Object.freeze({ clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, userAgent: "com.google.android.youtube/20.10.38 (Linux; U; Android 14)" });

/** Caption tracks from a player endpoint response. */
export function parsePlayerCaptionTracks(json: unknown): WatchPageInfo["captionTracks"] {
  return toTracks((json as { captions?: { playerCaptionsTracklistRenderer?: { captionTracks?: unknown } } } | null)?.captions?.playerCaptionsTracklistRenderer?.captionTracks);
}

function toTracks(value: unknown): WatchPageInfo["captionTracks"] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((track: { baseUrl?: unknown; languageCode?: unknown; kind?: unknown } | null) =>
    track && typeof track.baseUrl === "string" && track.baseUrl && typeof track.languageCode === "string" && track.languageCode
      ? [{ baseUrl: track.baseUrl, languageCode: track.languageCode, kind: typeof track.kind === "string" ? track.kind : undefined }]
      : []);
}

/** The best track for a language: human captions first, then auto captions,
 * then whatever is first. */
export function pickTrack(tracks: WatchPageInfo["captionTracks"], language: string): WatchPageInfo["captionTracks"][number] | undefined {
  return tracks.find((track) => track.languageCode === language && track.kind !== "asr")
    ?? tracks.find((track) => track.languageCode === language)
    ?? tracks[0];
}

export type PublicTranscriptPath = "transcript-panel" | "caption-track" | "app-player-caption-track";

export interface PublicTranscriptTrace {
  path: PublicTranscriptPath;
  pageMs: number;
  transcriptMs: number;
  /** Every path tried, in order, with what it gave. For the M0 numbers and
   * counts-only telemetry; never transcript text. */
  tried: Array<{ path: PublicTranscriptPath; status: number | null; segments: number; failure?: PathFailure }>;
}

/** One request's failure, recorded against its path. */
class RequestFailure extends Error {
  readonly failure: PathFailure;
  readonly status: number | null;
  constructor(failure: PathFailure, status: number | null = null) {
    super(failure);
    this.failure = failure;
    this.status = status;
  }
}

interface Answer {
  ok: boolean;
  status: number;
  url: string;
  body: string;
}

/** Only https on YouTube's own hosts. Relative URLs resolve against the watch
 * page origin. */
export function allowedUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw, YOUTUBE_ORIGIN);
  } catch {
    return null;
  }
  return url.protocol === "https:" && ALLOWED_HOSTS.has(url.hostname) && !url.username && !url.password ? url : null;
}

async function readCapped(response: FetchResponseLike, maxBytes: number): Promise<string> {
  const declared = Number(response.headers?.get("content-length") ?? Number.NaN);
  if (declared > maxBytes) throw new RequestFailure("too-large", response.status);
  if (response.body) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let size = 0;
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new RequestFailure("too-large", response.status);
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }
  const text = await response.text();
  if (Buffer.byteLength(text) > maxBytes) throw new RequestFailure("too-large", response.status);
  return text;
}

/** One bounded request: an allowed host, a per-request timeout joined with the
 * caller's signal, and a byte cap on the body. A non-2xx answer is a failure
 * unless `keepErrorBody` (the watch page, where a challenge hides in it). The
 * caller aborting stops everything with PublicTranscriptError. */
async function send(
  fetchImpl: FetchLike,
  raw: string,
  init: { method?: string; headers?: Record<string, string>; body?: string },
  limits: { maxBytes: number; timeoutMs: number; signal?: AbortSignal; keepErrorBody?: boolean },
): Promise<Answer> {
  const url = allowedUrl(raw);
  if (!url) throw new RequestFailure("host");
  const timeout = AbortSignal.timeout(limits.timeoutMs);
  const signal = limits.signal ? AbortSignal.any([limits.signal, timeout]) : timeout;
  try {
    const response = await fetchImpl(url.toString(), { ...init, signal });
    if (!response.ok && !limits.keepErrorBody) throw new RequestFailure("http", response.status);
    const body = await readCapped(response, limits.maxBytes);
    return { ok: response.ok, status: response.status, url: response.url, body };
  } catch (error) {
    if (limits.signal?.aborted) throw new PublicTranscriptError("aborted", "The transcript request was cancelled.");
    if (error instanceof RequestFailure) throw error;
    if (timeout.aborted) throw new RequestFailure("timeout");
    throw new RequestFailure("network");
  }
}

function parseBody(answer: Answer): unknown {
  try {
    return JSON.parse(answer.body);
  } catch {
    throw new RequestFailure("parse", answer.status);
  }
}

const PAGE_FAILURES: Partial<Record<PathFailure, { reason: PublicTranscriptFailure; message: string }>> = {
  timeout: { reason: "timeout", message: "The watch page took too long to answer." },
  "too-large": { reason: "too-large", message: "The watch page was larger than expected." },
};

/** Fetch the public transcript for one video. Only ever throws
 * PublicTranscriptError, with a reason the caller can count. Each path catches
 * its own request, parse and shape failures, records them in `tried`, and
 * falls through to the next. */
export async function fetchPublicTranscript(
  request: TranscriptRequest,
  options: PublicTranscriptOptions,
): Promise<TranscriptResult & { trace: PublicTranscriptTrace }> {
  if (!VIDEO_ID.test(request.videoId)) throw new PublicTranscriptError("bad-video-id", "That is not a YouTube video id.");
  const hl = request.language ?? "en";
  const headers: Record<string, string> = { "accept-language": `${hl},en;q=0.8` };
  if (options.userAgent) headers["user-agent"] = options.userAgent;
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const getJson = (url: string, init: Parameters<typeof send>[2]) => send(options.fetch, url, init, { maxBytes: MAX_JSON_BYTES, timeoutMs, signal: request.signal });

  const started = performance.now();
  let page: Answer;
  try {
    page = await send(options.fetch, `${YOUTUBE_ORIGIN}/watch?v=${request.videoId}&hl=${encodeURIComponent(hl)}`, { headers }, { maxBytes: MAX_PAGE_BYTES, timeoutMs, signal: request.signal, keepErrorBody: true });
  } catch (error) {
    if (!(error instanceof RequestFailure)) throw error;
    const known = PAGE_FAILURES[error.failure];
    throw new PublicTranscriptError(known?.reason ?? "network", known?.message ?? "The watch page could not be reached.");
  }
  if (isChallenge(page.url, page.body)) throw new PublicTranscriptError("challenged", "YouTube asked for a captcha or consent instead of the page.");
  if (!page.ok) throw new PublicTranscriptError("http", `The watch page answered ${page.status}.`);
  const info = parseWatchPage(page.body);
  const pageMs = performance.now() - started;
  const tried: PublicTranscriptTrace["tried"] = [];

  const attempt = async (path: PublicTranscriptPath, run: () => Promise<{ segments: TranscriptSegment[]; language: string; status: number }>) => {
    const since = performance.now();
    try {
      const { segments, language, status } = await run();
      tried.push({ path, status, segments: segments.length });
      if (!segments.length) return null;
      return { source: "public-transcript" as const, segments, language, trace: { path, pageMs, transcriptMs: performance.now() - since, tried } };
    } catch (error) {
      if (error instanceof PublicTranscriptError) throw error;
      const failed = error instanceof RequestFailure ? error : new RequestFailure("shape");
      tried.push({ path, status: failed.status, segments: 0, failure: failed.failure });
      return null;
    }
  };

  const readTrack = async (track: WatchPageInfo["captionTracks"][number]) => {
    const url = allowedUrl(track.baseUrl);
    if (!url) throw new RequestFailure("host");
    url.searchParams.set("fmt", "json3");
    const answer = await getJson(url.toString(), { headers });
    return { segments: answer.body.trim() ? parseJson3(parseBody(answer)) : [], language: track.languageCode, status: answer.status };
  };

  // Path 1: the "Show transcript" panel call the page makes.
  if (info.transcriptParams && info.apiKey && info.clientVersion) {
    const { apiKey, clientVersion, transcriptParams } = info;
    const panel = await attempt("transcript-panel", async () => {
      const answer = await getJson(`${YOUTUBE_ORIGIN}/youtubei/v1/get_transcript?key=${encodeURIComponent(apiKey)}&prettyPrint=false`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ context: { client: { clientName: "WEB", clientVersion, hl } }, params: transcriptParams }),
      });
      return { segments: parseTranscriptPanel(parseBody(answer)), language: hl, status: answer.status };
    });
    if (panel) return panel;
  }

  // Path 2: the caption track the web page lists.
  const webTrack = pickTrack(info.captionTracks, hl);
  if (webTrack) {
    const web = await attempt("caption-track", () => readTrack(webTrack));
    if (web) return web;
  }

  // Path 3: the player endpoint as the Android app client (own switch).
  if (typeof options.allowAppClient === "function" ? options.allowAppClient() : options.allowAppClient === true) {
    const app = await attempt("app-player-caption-track", async () => {
      const player = await getJson(`${YOUTUBE_ORIGIN}/youtubei/v1/player?prettyPrint=false`, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": APP_CLIENT.userAgent, "accept-language": headers["accept-language"] },
        body: JSON.stringify({ context: { client: { clientName: APP_CLIENT.clientName, clientVersion: APP_CLIENT.clientVersion, androidSdkVersion: APP_CLIENT.androidSdkVersion, hl } }, videoId: request.videoId }),
      });
      const track = pickTrack(parsePlayerCaptionTracks(parseBody(player)), hl);
      return track ? readTrack(track) : { segments: [], language: hl, status: player.status };
    });
    if (app) return app;
  }

  const anyTranscript = info.transcriptParams || info.captionTracks.length;
  throw new PublicTranscriptError(anyTranscript ? "page-shape" : "no-transcript", "The page did not give a transcript for this video.", tried);
}

/** The provider the registry walks. `available` is network-free. */
export function publicTranscriptProvider(options: PublicTranscriptOptions): TranscriptProvider {
  return {
    id: "public-transcript",
    available: (request) => VIDEO_ID.test(request.videoId),
    fetch: async (request) => {
      try {
        const { trace: _trace, ...result } = await fetchPublicTranscript(request, options);
        return result;
      } catch (error) {
        if (error instanceof PublicTranscriptError && error.reason === "no-transcript") return null;
        throw error;
      }
    },
  };
}
