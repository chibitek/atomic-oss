// /api/watch-along/* over a real HTTP server: bots are refused everywhere,
// a watch thread needs a valid video, the transcript answers with a count and
// never the words, and only an Administrator changes the switches.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WatchLiveState, WatchVideoRef } from "../../shared/watch-along.ts";
import { json, readBody } from "../harness/http.ts";
import type { RequestAuth } from "../request-auth.ts";
import type { SwitchLayer } from "../watch-along/kill-switches.ts";
import { createWatchAlongRoutes } from "./watch-along.ts";
import { dispatchRoutes } from "./table.ts";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise((done) => server.close(done))));
});

const STATE: WatchLiveState = {
  transcript: { source: "pasted", label: "Transcript you pasted" },
  detections: [],
  budget: { used: { liveCalls: 0, frames: 0, summaries: 0 }, limits: { liveCalls: 60, frames: 20, summaries: 1 }, warn: false, liveExhausted: false },
  hipaa: false,
  commenting: false,
  skipped: [],
};

const OWNER: RequestAuth = { kind: "loopback", scopes: ["admin", "client"] };
const CLIENT: RequestAuth = { kind: "session", session: {} as never, via: "cookie", scopes: ["client"] };

async function serve(auth: RequestAuth = OWNER, access = true) {
  let settings: SwitchLayer = {};
  const threads = new Map<string, WatchVideoRef>();
  const createThread = vi.fn((botId: string | undefined, video: WatchVideoRef) => {
    if (botId && botId !== "chibi") return null;
    threads.set("t1", video);
    return { botId: "chibi", threadId: "t1" };
  });
  const transcript = vi.fn(async () => ({ source: "public-transcript" as const, label: "Transcript from the YouTube page", segments: [{ startMs: 0, endMs: 1, text: "secret words" }], attempts: [{ id: "public-transcript" as const, outcome: "used" as const }] }));
  let held: number | "off" | null = 3;
  const appendLive = vi.fn(() => held);
  const speechFailure = vi.fn();
  const reports: unknown[] = [];
  const live = vi.fn(async () => ({ report: (playhead: unknown) => { reports.push(playhead); return STATE; }, state: () => STATE }));
  const ask = vi.fn(async (_botId: string, _threadId: string, _video: WatchVideoRef, input: { text: string }) =>
    input.text.includes("DOB") ? { ok: false as const, status: 400, code: "watch_private_data", error: "not sent" } : { ok: true as const, messageId: "m1", frame: "sent" as const });
  const end = vi.fn(async () => ({ ...STATE, summary: { status: "writing" as const } }));
  const routes = [createWatchAlongRoutes({
    fromBot: (req) => req.headers.authorization === "Bearer bot-token",
    access: () => access,
    createThread,
    watchVideo: (botId, threadId) => (botId === "chibi" ? threads.get(threadId) ?? null : null),
    transcript,
    appendLive,
    speechFailure,
    settings: () => settings,
    saveSettings: (next) => { settings = next; },
    status: () => ({ effective: { publicTranscript: settings.publicTranscript !== false } }),
    live,
    ask,
    end,
  })];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const handled = await dispatchRoutes(routes, { req, res, url, path: url.pathname, method: req.method ?? "GET", auth, json, readBody });
    if (!handled) json(res, 404, { from: "inline routes" });
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const send = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, headers: { ...headers, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  return { send, createThread, transcript, appendLive, speechFailure, live, reports, ask, end, settings: () => settings, setLive: (next: typeof held) => { held = next; } };
}

describe("/api/watch-along", () => {
  it("leaves other paths to the next handler", async () => {
    const { send } = await serve();
    expect(await send("GET", "/api/watch")).toEqual({ status: 404, body: { from: "inline routes" } });
  });

  it("refuses a bot on every route", async () => {
    const { send, createThread } = await serve();
    for (const [method, path] of [["POST", "/api/watch-along/threads"], ["POST", "/api/watch-along/transcript"], ["POST", "/api/watch-along/live-transcript"], ["GET", "/api/watch-along/settings"]] as const) {
      expect((await send(method, path, method === "GET" ? undefined : { videoId: "dQw4w9WgXcQ", startS: 0 }, { authorization: "Bearer bot-token" })).status).toBe(403);
    }
    expect(createThread).not.toHaveBeenCalled();
  });

  it("refuses the owner on a computer without Chibitek access and opens no thread", async () => {
    const { send, createThread } = await serve(OWNER, false);
    expect(await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 })).toEqual({ status: 403, body: { error: "Watch-Along is not available on this computer" } });
    expect(createThread).not.toHaveBeenCalled();
  });

  it("opens a watch thread on Chibi for a valid video and refuses anything else", async () => {
    const { send, createThread } = await serve();
    expect(await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 90 })).toEqual({ status: 200, body: { botId: "chibi", threadId: "t1" } });
    expect(createThread).toHaveBeenCalledWith(undefined, { videoId: "dQw4w9WgXcQ", startS: 90 });
    expect((await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ" })).status).toBe(200);
    for (const body of [{ videoId: "nope", startS: 0 }, { videoId: "dQw4w9WgXcQ", startS: -1 }, { videoId: "dQw4w9WgXcQ", botId: 7 }, []]) {
      expect((await send("POST", "/api/watch-along/threads", body)).status).toBe(400);
    }
    expect((await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", botId: "ghost" })).status).toBe(404);
  });

  it("answers the transcript source and a count, never the words", async () => {
    const { send, transcript } = await serve();
    expect((await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1" })).status).toBe(404);
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    const got = await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1" });
    expect(got).toEqual({ status: 200, body: { source: "public-transcript", label: "Transcript from the YouTube page", segments: 1, attempts: [{ id: "public-transcript", outcome: "used" }] } });
    expect(JSON.stringify(got)).not.toContain("secret");
    expect(transcript).toHaveBeenCalledWith("t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, { onDevice: false });
    await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1", onDevice: true });
    expect(transcript).toHaveBeenLastCalledWith("t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, { onDevice: true });
    expect((await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1", onDevice: "yes" })).status).toBe(400);
  });

  it("takes segments heard on the Mac, validated, and says when to stop listening", async () => {
    const { send, appendLive, setLive } = await serve();
    const segments = [{ startMs: 1_000, endMs: 3_500, text: " heard words " }];
    expect((await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", segments })).status).toBe(404);
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    const got = await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", segments });
    expect(got).toEqual({ status: 200, body: { segments: 3 } });
    expect(appendLive).toHaveBeenCalledWith("t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, [{ startMs: 1_000, endMs: 3_500, text: "heard words" }]);
    for (const bad of [[], [{ startMs: 5, endMs: 4, text: "x" }], [{ startMs: 0, endMs: 1, text: " " }], [{ startMs: 0.5, endMs: 1, text: "x" }], Array.from({ length: 51 }, () => segments[0])]) {
      expect((await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", segments: bad })).status).toBe(400);
    }
    setLive("off");
    expect(await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", segments })).toMatchObject({ status: 409, body: { stop: "switched-off" } });
    setLive(null);
    expect(await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", segments })).toMatchObject({ status: 409, body: { stop: "not-live" } });
  });

  it("counts why on-device speech stopped, and nothing else", async () => {
    const { send, speechFailure } = await serve();
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect((await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", failure: "no-audio" })).status).toBe(200);
    expect(speechFailure).toHaveBeenCalledWith("no-audio");
    expect((await send("POST", "/api/watch-along/live-transcript", { botId: "chibi", threadId: "t1", failure: "the words were" })).status).toBe(400);
    expect(speechFailure).toHaveBeenCalledTimes(1);
  });

  it("takes a pasted transcript with times and refuses one without", async () => {
    const { send, transcript } = await serve();
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect((await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1", pasted: "0:00\nhello there" })).status).toBe(200);
    expect(transcript).toHaveBeenLastCalledWith("t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, { onDevice: false, pasted: [{ startMs: 0, endMs: 4_000, text: "hello there" }] });
    expect(await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1", pasted: "no times here" })).toEqual({
      status: 400, body: { error: "Paste the transcript with its times, as YouTube's Show transcript panel copies it." },
    });
    expect((await send("POST", "/api/watch-along/transcript", { botId: "chibi", threadId: "t1", pasted: 5 })).status).toBe(400);
  });

  it("reports the playhead to the thread's live session and answers its state", async () => {
    const { send, live, reports } = await serve();
    const report = { botId: "chibi", threadId: "t1", positionMs: 30_000, rate: 1.5, playing: true };
    expect((await send("POST", "/api/watch-along/playback", report)).status).toBe(404);
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect(await send("POST", "/api/watch-along/playback", report)).toEqual({ status: 200, body: STATE });
    expect(reports).toEqual([{ positionMs: 30_000, rate: 1.5, playing: true }]);
    expect(live).toHaveBeenCalledWith("chibi", "t1", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect(await send("GET", "/api/watch-along/state?botId=chibi&threadId=t1")).toEqual({ status: 200, body: STATE });
    expect((await send("GET", "/api/watch-along/state?botId=chibi&threadId=t9")).status).toBe(404);
    for (const bad of [{ positionMs: -1 }, { rate: 3 }, { rate: 0.1 }, { playing: "yes" }, { positionMs: Number.MAX_SAFE_INTEGER }]) {
      expect((await send("POST", "/api/watch-along/playback", { ...report, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send("POST", "/api/watch-along/playback", report, { authorization: "Bearer bot-token" })).status).toBe(403);
  });

  it("passes a question with its paused second and frame, and answers refusals as they come", async () => {
    const { send, ask } = await serve();
    const question = { botId: "chibi", threadId: "t1", text: "  what is that command?  ", atMs: 222_000.4, frame: "data:image/jpeg;base64,AAAA" };
    expect((await send("POST", "/api/watch-along/ask", question)).status).toBe(404);
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect(await send("POST", "/api/watch-along/ask", question)).toEqual({ status: 202, body: { messageId: "m1", frame: "sent" } });
    expect(ask).toHaveBeenCalledWith("chibi", "t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, { text: "what is that command?", atMs: 222_000, frame: question.frame });
    expect(await send("POST", "/api/watch-along/ask", { ...question, text: "DOB 1/2/1980" })).toEqual({ status: 400, body: { error: "not sent", code: "watch_private_data" } });
    for (const bad of [{ text: "  " }, { atMs: -5 }, { atMs: "3:42" }]) {
      expect((await send("POST", "/api/watch-along/ask", { ...question, ...bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await send("POST", "/api/watch-along/ask", question, { authorization: "Bearer bot-token" })).status).toBe(403);
  });

  it("starts the summary at the end of the video and validates where it stopped", async () => {
    const { send, end } = await serve();
    expect((await send("POST", "/api/watch-along/end", { botId: "chibi", threadId: "t1", atMs: 1_000 })).status).toBe(404);
    await send("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
    expect(await send("POST", "/api/watch-along/end", { botId: "chibi", threadId: "t1", atMs: 212_000.6 })).toEqual({ status: 200, body: { ...STATE, summary: { status: "writing" } } });
    expect(end).toHaveBeenCalledWith("chibi", "t1", { videoId: "dQw4w9WgXcQ", startS: 0 }, 212_001);
    expect((await send("POST", "/api/watch-along/end", { botId: "chibi", threadId: "t1", atMs: "end" })).status).toBe(400);
  });

  it("lets an Administrator change the switches and validates them", async () => {
    const { send, settings } = await serve();
    expect(await send("PUT", "/api/watch-along/settings", { publicTranscript: false })).toEqual({ status: 200, body: { settings: { publicTranscript: false }, effective: { publicTranscript: false } } });
    expect((await send("PUT", "/api/watch-along/settings", { allowAppClient: false })).body.settings).toEqual({ publicTranscript: false, allowAppClient: false });
    expect((await send("PUT", "/api/watch-along/settings", { onDeviceSpeech: false })).body.settings).toEqual({ publicTranscript: false, allowAppClient: false, onDeviceSpeech: false });
    for (const body of [{}, { publicTranscript: "off" }, { ownedCaptions: false }, null]) {
      expect((await send("PUT", "/api/watch-along/settings", body)).status).toBe(400);
    }
    expect(settings()).toEqual({ publicTranscript: false, allowAppClient: false, onDeviceSpeech: false });
  });

  it("refuses a switch change from someone who is not an Administrator", async () => {
    const { send, settings } = await serve(CLIENT);
    expect((await send("PUT", "/api/watch-along/settings", { publicTranscript: true })).status).toBe(403);
    expect(settings()).toEqual({});
  });
});
