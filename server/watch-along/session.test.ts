import { describe, expect, it, vi } from "vitest";

import { killSwitchInputs, type SwitchLayer } from "./kill-switches.ts";
import { onDeviceSpeechProvider } from "./on-device-speech.ts";
import { SessionTranscripts, SOURCE_LABELS, startTranscript, TranscriptCounts, type TranscriptSessionDeps } from "./session.ts";
import type { TranscriptPolicy, TranscriptProvider } from "./transcript-sources.ts";
import { publicTranscriptProvider, type FetchLike } from "./youtube-public-transcript.ts";

const VIDEO = { videoId: "abcdefghijk" };
const WATCH_HTML = `<script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk","languageCode":"en","kind":"asr"}],"audioTracks":[]}}};</script>`;
const PLAYER_JSON = JSON.stringify({ captions: { playerCaptionsTracklistRenderer: { captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=abcdefghijk&app=1", languageCode: "en" }] } } });
const TRACK_JSON = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 1000, segs: [{ utf8: "secret words" }] }] });

/** The web caption track answers empty, as in M0; only the app client track has text. */
function youtube(seen: string[], onPlayer?: () => void): FetchLike {
  return async (url) => {
    seen.push(url);
    const body = url.startsWith("https://www.youtube.com/watch") ? WATCH_HTML
      : url.startsWith("https://www.youtube.com/youtubei/v1/player") ? (onPlayer?.(), PLAYER_JSON)
      : url.includes("app=1") ? TRACK_JSON
      : "";
    return { ok: true, status: 200, url, text: async () => body };
  };
}

function onDevice(): TranscriptProvider & { fetch: ReturnType<typeof vi.fn> } {
  return { id: "on-device", available: () => true, fetch: vi.fn(async () => ({ source: "on-device" as const, segments: [{ startMs: 0, endMs: 500, text: "heard" }] })) };
}

function deps(options: { policy?: TranscriptPolicy; settings?: SwitchLayer; managed?: SwitchLayer; remote?: SwitchLayer; seen?: string[]; local?: TranscriptProvider; onPlayer?: () => void } = {}) {
  const layers = { settings: options.settings ?? {}, managed: options.managed ?? {}, remote: options.remote ?? {} };
  const refreshRemote = vi.fn(async () => undefined);
  const counts = new TranscriptCounts();
  const value: TranscriptSessionDeps = {
    policy: () => options.policy ?? { hipaa: false, chibitekSignedIn: true },
    inputs: () => killSwitchInputs(layers),
    refreshRemote,
    providers: (allowAppClient) => [publicTranscriptProvider({ fetch: youtube(options.seen ?? [], options.onPlayer), allowAppClient }), ...(options.local ? [options.local] : [])],
    counts,
  };
  return { value, layers, refreshRemote, counts };
}

describe("startTranscript", () => {
  it("uses the public page through the app client path for a Chibitek-signed-in person, and says so", async () => {
    const seen: string[] = [];
    const { value, refreshRemote } = deps({ seen });
    const transcript = await startTranscript(value, VIDEO);
    expect(transcript).toMatchObject({ source: "public-transcript", label: "Transcript from the YouTube page", segments: [{ text: "secret words" }] });
    expect(refreshRemote).toHaveBeenCalledTimes(1);
    expect(seen.some((url) => url.includes("/youtubei/v1/player"))).toBe(true);
  });

  it("A4b: with publicTranscript off, no request goes to YouTube and on-device speech takes over", async () => {
    for (const layer of ["settings", "managed", "remote"] as const) {
      const seen: string[] = [];
      const local = onDevice();
      const { value, refreshRemote } = deps({ seen, local, [layer]: { publicTranscript: false } });
      const transcript = await startTranscript(value, VIDEO);
      expect(seen).toEqual([]);
      expect(transcript.source).toBe("on-device");
      expect(transcript.attempts[0]).toEqual({ id: "public-transcript", outcome: "disabled" });
      // Off locally: the remote flag cannot change that, so it is not fetched.
      expect(refreshRemote).toHaveBeenCalledTimes(layer === "remote" ? 1 : 0);
    }
  });

  it("never uses the app client path for someone not signed in with Chibitek", async () => {
    const seen: string[] = [];
    const { value } = deps({ seen, policy: { hipaa: false, chibitekSignedIn: false }, settings: { publicTranscript: true, allowAppClient: true } });
    const transcript = await startTranscript(value, VIDEO);
    expect(seen.some((url) => url.includes("/youtubei/v1/player"))).toBe(false);
    expect(transcript.source).toBe("none");
    // With no setting, the public page is off for them and nothing is fetched at all.
    const quiet: string[] = [];
    const guest = deps({ seen: quiet, policy: { hipaa: false, chibitekSignedIn: false } });
    expect((await startTranscript(guest.value, VIDEO)).source).toBe("none");
    expect(quiet).toEqual([]);
    expect(guest.refreshRemote).not.toHaveBeenCalled();
  });

  it("reads the app client switch just before that path, so a flip mid-session holds", async () => {
    const seen: string[] = [];
    const fetch = youtube(seen);
    const state = deps({ seen });
    // The web track runs first; the remote flag turns the app client off while it is read.
    state.value.providers = (allowAppClient) => [publicTranscriptProvider({
      fetch: async (url, init) => {
        if (url.includes("timedtext") && !url.includes("app=1")) state.layers.remote.allowAppClient = false;
        return fetch(url, init);
      },
      allowAppClient,
    })];
    const transcript = await startTranscript(state.value, VIDEO);
    expect(seen.some((url) => url.includes("/youtubei/v1/player"))).toBe(false);
    expect(transcript.source).toBe("none");
  });

  it("in HIPAA mode skips every network source and does not fetch the remote flag", async () => {
    const seen: string[] = [];
    const local = onDevice();
    const { value, refreshRemote } = deps({ seen, local, policy: { hipaa: true, chibitekSignedIn: true }, settings: { publicTranscript: true } });
    const transcript = await startTranscript(value, VIDEO);
    expect(seen).toEqual([]);
    expect(refreshRemote).not.toHaveBeenCalled();
    expect(transcript.source).toBe("on-device");
  });

  it("falls to metadata mode with one sentence when nothing has a transcript", async () => {
    const { value } = deps({ settings: { publicTranscript: false } });
    expect(await startTranscript(value, VIDEO)).toMatchObject({ source: "none", label: SOURCE_LABELS.none, segments: [] });
    expect(SOURCE_LABELS.none).toBe("No transcript for this video, so comments are limited.");
  });

  it("counts sources and attempts, never words", async () => {
    const { value, counts } = deps();
    await startTranscript(value, VIDEO);
    const off = deps({ remote: { publicTranscript: false } });
    off.value.counts = counts;
    await startTranscript(off.value, VIDEO);
    const snapshot = counts.snapshot();
    expect(snapshot).toEqual({
      sessions: 2,
      bySource: { "public-transcript": 1, none: 1 },
      attempts: { "public-transcript": { used: 1, disabled: 1 } },
      speechFailures: {},
    });
    expect(JSON.stringify(snapshot)).not.toContain("secret");
  });
});

describe("on-device speech", () => {
  it("is the live fallback when the public page is off, and says so in the header", async () => {
    const { value } = deps({ settings: { publicTranscript: false }, local: onDeviceSpeechProvider(true) });
    expect(await startTranscript(value, VIDEO)).toMatchObject({
      source: "on-device", label: "Transcript from speech recognition on this Mac", segments: [],
      attempts: [{ id: "public-transcript", outcome: "disabled" }, { id: "on-device", outcome: "used" }],
    });
  });

  it("is skipped when this computer cannot hear the player (Windows, Intel, a browser)", async () => {
    const { value } = deps({ settings: { publicTranscript: false }, local: onDeviceSpeechProvider(false) });
    expect(await startTranscript(value, VIDEO)).toMatchObject({ source: "none", attempts: [{ outcome: "disabled" }, { id: "on-device", outcome: "unavailable" }] });
  });

  it("can be switched off from any layer", async () => {
    for (const layer of ["settings", "managed", "remote"] as const) {
      const { value } = deps({ settings: { publicTranscript: false }, [layer]: { publicTranscript: false, onDeviceSpeech: false }, local: onDeviceSpeechProvider(true) });
      expect((await startTranscript(value, VIDEO)).source).toBe("none");
    }
  });

  it("still runs in HIPAA mode, since nothing leaves the Mac", async () => {
    const { value } = deps({ policy: { hipaa: true, chibitekSignedIn: true }, local: onDeviceSpeechProvider(true) });
    expect((await startTranscript(value, VIDEO)).source).toBe("on-device");
  });

  it("counts why speech stopped", () => {
    const counts = new TranscriptCounts();
    counts.recordSpeechFailure("no-audio");
    counts.recordSpeechFailure("no-audio");
    expect(counts.snapshot().speechFailures).toEqual({ "no-audio": 2 });
  });
});

describe("SessionTranscripts", () => {
  it("adds heard segments in video order to an on-device session only", () => {
    const store = new SessionTranscripts();
    store.set("live", "abcdefghijk", { source: "on-device", label: "", segments: [], attempts: [] });
    store.set("page", "abcdefghijk", { source: "public-transcript", label: "", segments: [], attempts: [] });
    expect(store.appendLive("live", "abcdefghijk", [{ startMs: 5_000, endMs: 8_000, text: "second" }])).toBe(1);
    expect(store.appendLive("live", "abcdefghijk", [{ startMs: 1_000, endMs: 4_000, text: "first" }])).toBe(2);
    expect(store.get("live", "abcdefghijk")!.segments.map((segment) => segment.text)).toEqual(["first", "second"]);
    expect(store.appendLive("page", "abcdefghijk", [{ startMs: 0, endMs: 1, text: "x" }])).toBeNull();
    expect(store.appendLive("live", "zzzzzzzzzzz", [{ startMs: 0, endMs: 1, text: "x" }])).toBeNull();
    expect(store.appendLive("gone", "abcdefghijk", [{ startMs: 0, endMs: 1, text: "x" }])).toBeNull();
  });

  it("replaces a stretch heard again after seeking back instead of doubling it", () => {
    const store = new SessionTranscripts();
    store.set("live", "abcdefghijk", { source: "on-device", label: "", segments: [], attempts: [] });
    store.appendLive("live", "abcdefghijk", [{ startMs: 10_000, endMs: 14_000, text: "first try" }, { startMs: 14_000, endMs: 18_000, text: "next" }]);
    store.appendLive("live", "abcdefghijk", [{ startMs: 10_400, endMs: 14_200, text: "second try" }]);
    expect(store.get("live", "abcdefghijk")!.segments.map((segment) => segment.text)).toEqual(["second try", "next"]);
  });


  it("keeps the newest sessions in memory and matches the video", () => {
    const store = new SessionTranscripts(2);
    const transcript = { source: "none" as const, label: "", segments: [], attempts: [] };
    store.set("a", "abcdefghijk", transcript);
    store.set("b", "abcdefghijk", transcript);
    store.set("c", "abcdefghijk", transcript);
    expect(store.get("a", "abcdefghijk")).toBeNull();
    expect(store.get("c", "abcdefghijk")).toBe(transcript);
    expect(store.get("c", "zzzzzzzzzzz")).toBeNull();
  });
});
