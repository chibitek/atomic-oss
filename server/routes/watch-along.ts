// Watch-Along's server routes (docs/chibitek/watch-along/spec.md, plan Task 8):
//
//   POST /api/watch-along/threads     { botId?, videoId, startS }  → { botId, threadId }
//   POST /api/watch-along/transcript  { botId, threadId, onDevice?, pasted? } → { source, label, segments, attempts }
//   POST /api/watch-along/live-transcript { botId, threadId, segments } or { botId, threadId, failure }
//   GET  /api/watch-along/settings                                 → switches, what they come to, counts
//   PUT  /api/watch-along/settings    { publicTranscript?, allowAppClient? }  (Administrator)
//   POST /api/watch-along/playback    { botId, threadId, positionMs, rate, playing }  → live state
//   GET  /api/watch-along/state?botId=&threadId=                   → live state
//   POST /api/watch-along/ask         { botId, threadId, text, atMs, frame? }  → { messageId, frame }
//   POST /api/watch-along/end         { botId, threadId, atMs }    → live state (the summary starts once)
//
// Admin scope by path (request-auth.ts). A bot's token is refused on every
// route: a watch session is the person's. `segments` is a count; the text
// stays in the server's memory for the session. `onDevice` is the desktop
// saying it can hear the player on this Mac; live-transcript is where that
// text arrives, and it answers 409 once the session should stop listening.
import type { IncomingMessage } from "node:http";

import { MAX_START_S, watchVideoRef, type WatchFrameOutcome, type WatchLiveState, type WatchVideoRef } from "../../shared/watch-along.ts";
import type { RequestAuth } from "../request-auth.ts";
import { WATCH_SWITCHES, type SwitchLayer } from "../watch-along/kill-switches.ts";
import { isSpeechFailure, liveSegments, type SpeechFailure } from "../watch-along/on-device-speech.ts";
import { parsePastedTranscript } from "../watch-along/pasted-transcript.ts";
import type { SessionTranscript } from "../watch-along/session.ts";
import type { TranscriptSegment } from "../watch-along/transcript-sources.ts";
import { PASS, type RouteHandler } from "./table.ts";

export interface WatchAlongRouteDeps {
  fromBot(req: IncomingMessage): boolean;
  /** Chibitek-signed-in (server/watch-along/access.ts); every route is refused without it. */
  access(): boolean;
  /** Chibi unless a bot is named. Null when that bot does not exist. */
  createThread(botId: string | undefined, video: WatchVideoRef): { botId: string; threadId: string } | null;
  /** The watch thread's video, or null when the thread is not a watch thread. */
  watchVideo(botId: string, threadId: string): WatchVideoRef | null;
  /** `pasted`: segments the person supplied, for the pasted provider. */
  transcript(threadId: string, video: WatchVideoRef, options: { onDevice: boolean; pasted?: TranscriptSegment[] }): Promise<SessionTranscript>;
  /** Segments heard on the Mac: how many the session holds, "off" when the
   * on-device switch is off now, or null when the session is not on-device. */
  appendLive(threadId: string, video: WatchVideoRef, segments: TranscriptSegment[]): number | "off" | null;
  speechFailure(reason: SpeechFailure): void;
  settings(): SwitchLayer;
  saveSettings(next: SwitchLayer): void;
  /** What the switches come to now, the layers that decided, and counts. */
  status(): Record<string, unknown>;
  /** The thread's live commentary session, started (with its transcript)
   * on first use. */
  live(botId: string, threadId: string, video: WatchVideoRef): Promise<WatchLiveSessionHandle>;
  /** The video ended or the person wrapped up: start the summary once. */
  end(botId: string, threadId: string, video: WatchVideoRef, atMs: number): Promise<WatchLiveState>;
  /** Pause and ask: the question, refused or started as a turn. */
  ask(botId: string, threadId: string, video: WatchVideoRef, input: WatchAskInput): Promise<WatchAskResult>;
}

export interface WatchAskInput {
  text: string;
  /** The paused second. */
  atMs: number;
  /** The player area as a JPEG data URL (watch:captureFrame), when captured. */
  frame?: unknown;
}

export type WatchAskResult =
  | { ok: true; messageId: string; frame: WatchFrameOutcome }
  | { ok: false; status: number; error: string; code?: string };

export interface WatchLiveSessionHandle {
  report(playhead: { positionMs: number; rate: number; playing: boolean }): WatchLiveState;
  state(): WatchLiveState;
}

/** A playhead report from untrusted input, or null. */
export function playheadReport(body: Record<string, unknown>): { positionMs: number; rate: number; playing: boolean } | null {
  const { positionMs, rate, playing } = body;
  if (typeof positionMs !== "number" || !Number.isFinite(positionMs) || positionMs < 0 || positionMs > MAX_START_S * 1000) return null;
  if (typeof rate !== "number" || !Number.isFinite(rate) || rate < 0.25 || rate > 2) return null;
  if (typeof playing !== "boolean") return null;
  return { positionMs, rate, playing };
}

const desktopOwner = (auth: RequestAuth) => auth.kind === "loopback" && auth.trust !== "service";
const administrator = (auth: RequestAuth) => (desktopOwner(auth) || auth.kind === "session") && auth.scopes.includes("admin");
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);

export function createWatchAlongRoutes(deps: WatchAlongRouteDeps): RouteHandler {
  return async ({ req, res, url, path, method, auth, json, readBody }) => {
    if (!path.startsWith("/api/watch-along/")) return PASS;
    if (deps.fromBot(req)) return json(res, 403, { error: "Watch-Along is for the person using Atomic, not a bot" });
    if (!deps.access()) return json(res, 403, { error: "Watch-Along is not available on this computer" });

    if (path === "/api/watch-along/threads") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      const video = watchVideoRef(isRecord(body) ? { videoId: body.videoId, startS: body.startS ?? 0 } : null);
      if (!isRecord(body) || !video) return json(res, 400, { error: "send { videoId, startS }" });
      if (body.botId !== undefined && typeof body.botId !== "string") return json(res, 400, { error: "botId must be a string" });
      const created = deps.createThread(body.botId as string | undefined, video);
      return created ? json(res, 200, created) : json(res, 404, { error: "That bot is not here" });
    }

    if (path === "/api/watch-along/transcript") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      if (!isRecord(body) || typeof body.botId !== "string" || typeof body.threadId !== "string") return json(res, 400, { error: "send { botId, threadId }" });
      if (body.onDevice !== undefined && typeof body.onDevice !== "boolean") return json(res, 400, { error: "onDevice must be true or false" });
      const video = deps.watchVideo(body.botId, body.threadId);
      if (!video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      if (body.pasted !== undefined && typeof body.pasted !== "string") return json(res, 400, { error: "pasted must be text" });
      const pasted = typeof body.pasted === "string" ? parsePastedTranscript(body.pasted) : undefined;
      if (pasted === null) return json(res, 400, { error: "Paste the transcript with its times, as YouTube's Show transcript panel copies it." });
      const transcript = await deps.transcript(body.threadId, video, { onDevice: body.onDevice === true, ...(pasted ? { pasted } : {}) });
      return json(res, 200, { source: transcript.source, label: transcript.label, segments: transcript.segments.length, attempts: transcript.attempts });
    }

    if (path === "/api/watch-along/live-transcript") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      if (!isRecord(body) || typeof body.botId !== "string" || typeof body.threadId !== "string") return json(res, 400, { error: "send { botId, threadId, segments }" });
      const video = deps.watchVideo(body.botId, body.threadId);
      if (!video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      if (body.failure !== undefined) {
        if (!isSpeechFailure(body.failure)) return json(res, 400, { error: "unknown failure" });
        deps.speechFailure(body.failure);
        return json(res, 200, { ok: true });
      }
      const segments = liveSegments(body.segments);
      if (!segments) return json(res, 400, { error: "send up to 50 segments of { startMs, endMs, text }" });
      const held = deps.appendLive(body.threadId, video, segments);
      if (held === "off") return json(res, 409, { error: "On-device speech is switched off for Watch-Along", stop: "switched-off" });
      if (held === null) return json(res, 409, { error: "This session is not using on-device speech", stop: "not-live" });
      return json(res, 200, { segments: held });
    }

    if (path === "/api/watch-along/playback") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      if (!isRecord(body) || typeof body.botId !== "string" || typeof body.threadId !== "string") return json(res, 400, { error: "send { botId, threadId, positionMs, rate, playing }" });
      const playhead = playheadReport(body);
      if (!playhead) return json(res, 400, { error: "positionMs, rate (0.25 to 2) and playing are required" });
      const video = deps.watchVideo(body.botId, body.threadId);
      if (!video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      const session = await deps.live(body.botId, body.threadId, video);
      return json(res, 200, session.report(playhead));
    }

    if (path === "/api/watch-along/state") {
      if (method !== "GET") return json(res, 405, { error: "method not allowed" });
      const botId = url.searchParams.get("botId");
      const threadId = url.searchParams.get("threadId");
      const video = botId && threadId ? deps.watchVideo(botId, threadId) : null;
      if (!botId || !threadId || !video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      return json(res, 200, (await deps.live(botId, threadId, video)).state());
    }

    if (path === "/api/watch-along/end") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      if (!isRecord(body) || typeof body.botId !== "string" || typeof body.threadId !== "string") return json(res, 400, { error: "send { botId, threadId, atMs }" });
      const atMs = body.atMs;
      if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0 || atMs > MAX_START_S * 1000) return json(res, 400, { error: "atMs must be where the video stopped, in milliseconds" });
      const video = deps.watchVideo(body.botId, body.threadId);
      if (!video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      return json(res, 200, await deps.end(body.botId, body.threadId, video, Math.round(atMs)));
    }

    if (path === "/api/watch-along/ask") {
      if (method !== "POST") return json(res, 405, { error: "method not allowed" });
      const body = await readBody(req);
      if (!isRecord(body) || typeof body.botId !== "string" || typeof body.threadId !== "string") return json(res, 400, { error: "send { botId, threadId, text, atMs, frame? }" });
      const text = typeof body.text === "string" ? body.text.trim() : "";
      const atMs = body.atMs;
      if (!text) return json(res, 400, { error: "Type a question first." });
      if (typeof atMs !== "number" || !Number.isFinite(atMs) || atMs < 0 || atMs > MAX_START_S * 1000) return json(res, 400, { error: "atMs must be the paused second in milliseconds" });
      const video = deps.watchVideo(body.botId, body.threadId);
      if (!video) return json(res, 404, { error: "That is not a Watch-Along thread" });
      const result = await deps.ask(body.botId, body.threadId, video, { text, atMs: Math.round(atMs), frame: body.frame });
      return result.ok
        ? json(res, 202, { messageId: result.messageId, frame: result.frame })
        : json(res, result.status, { error: result.error, ...(result.code ? { code: result.code } : {}) });
    }

    if (path === "/api/watch-along/settings") {
      if (method === "GET") return json(res, 200, { settings: deps.settings(), ...deps.status() });
      if (method !== "PUT") return json(res, 405, { error: "method not allowed" });
      if (!administrator(auth)) return json(res, 403, { error: "Only an Administrator can change Watch-Along transcript settings" });
      const body = await readBody(req);
      const keys = isRecord(body) ? Object.keys(body) : [];
      if (!isRecord(body) || !keys.length || keys.some((key) => !(WATCH_SWITCHES as readonly string[]).includes(key) || typeof body[key] !== "boolean")) {
        return json(res, 400, { error: "send { publicTranscript?: boolean, allowAppClient?: boolean, onDeviceSpeech?: boolean }" });
      }
      deps.saveSettings({ ...deps.settings(), ...(body as SwitchLayer) });
      return json(res, 200, { settings: deps.settings(), ...deps.status() });
    }

    return json(res, 404, { error: "not found" });
  };
}
