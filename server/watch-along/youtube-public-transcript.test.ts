import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  allowedUrl, fetchPublicTranscript, isChallenge, MAX_JSON_BYTES, MAX_PAGE_BYTES, parseJson3, parseTranscriptPanel, parseWatchPage,
  publicTranscriptProvider, PublicTranscriptError, type FetchLike,
} from "./youtube-public-transcript.ts";

const WATCH_HTML = `<script>ytcfg.set({"INNERTUBE_API_KEY":"test-key","INNERTUBE_CLIENT_VERSION":"2.20261001.00.00"});</script>
<script>var ytInitialPlayerResponse = {"captions":{"playerCaptionsTracklistRenderer":{"captionTracks":[{"baseUrl":"https://www.youtube.com/api/timedtext?v=abcdefghijk\\u0026lang=en","languageCode":"en","kind":"asr"}],"audioTracks":[]}}};</script>
<script>var ytInitialData = {"engagementPanels":[{"continuationItemRenderer":{"continuationEndpoint":{"getTranscriptEndpoint":{"params":"CgtwYXJhbXM%3D"}}}}]};</script>`;

const PANEL = {
  actions: [{ updateEngagementPanelAction: { content: { transcriptRenderer: { content: { transcriptSearchPanelRenderer: { body: { transcriptSegmentListRenderer: { initialSegments: [
    { transcriptSegmentRenderer: { startMs: "4200", endMs: "6100", snippet: { runs: [{ text: "second  line" }] } } },
    { transcriptSegmentRenderer: { startMs: "0", endMs: "4200", snippet: { runs: [{ text: "first " }, { text: "line" }] } } },
    { transcriptSectionHeaderRenderer: { startMs: "0" } },
    { transcriptSegmentRenderer: { startMs: "7000", endMs: "8000", snippet: { simpleText: "  " } } },
  ] } } } } } } } }],
};

function fakeFetch(routes: Record<string, { status?: number; url?: string; body: string }>, seen: string[] = []): FetchLike {
  return async (url) => {
    seen.push(url);
    const key = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!key) return { ok: false, status: 404, url, text: async () => "" };
    const route = routes[key];
    const status = route.status ?? 200;
    return { ok: status < 400, status, url: route.url ?? url, text: async () => route.body };
  };
}

describe("parseWatchPage", () => {
  it("finds the api key, client version, transcript params and caption tracks", () => {
    expect(parseWatchPage(WATCH_HTML)).toEqual({
      apiKey: "test-key",
      clientVersion: "2.20261001.00.00",
      transcriptParams: "CgtwYXJhbXM%3D",
      captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?v=abcdefghijk&lang=en", languageCode: "en", kind: "asr" }],
    });
  });

  it("leaves pieces undefined on a page that changed shape", () => {
    expect(parseWatchPage("<html>nothing here</html>")).toEqual({ apiKey: undefined, clientVersion: undefined, transcriptParams: undefined, captionTracks: [] });
  });
});

describe("parsers", () => {
  it("reads transcript panel segments in time order and drops empty ones", () => {
    expect(parseTranscriptPanel(PANEL)).toEqual([
      { startMs: 0, endMs: 4200, text: "first line" },
      { startMs: 4200, endMs: 6100, text: "second line" },
    ]);
  });

  it("reads json3 caption events", () => {
    expect(parseJson3({ events: [{ tStartMs: 0, dDurationMs: 1500, segs: [{ utf8: "hello" }, { utf8: " there" }] }, { tStartMs: 1500, segs: [{ utf8: "\n" }] }, { tStartMs: 9 }] }))
      .toEqual([{ startMs: 0, endMs: 1500, text: "hello there" }]);
  });

  it("spots captcha and consent answers", () => {
    expect(isChallenge("https://www.google.com/sorry/index?continue=x", "")).toBe(true);
    expect(isChallenge("https://consent.youtube.com/m?continue=x", "")).toBe(true);
    expect(isChallenge("https://www.youtube.com/watch?v=x", "Sign in to confirm you're not a bot")).toBe(true);
    expect(isChallenge("https://www.youtube.com/watch?v=x", "<html>ok</html>")).toBe(false);
  });
});

describe("fetchPublicTranscript", () => {
  it("uses the transcript panel first", async () => {
    const seen: string[] = [];
    const result = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, "https://www.youtube.com/youtubei/v1/get_transcript": { body: JSON.stringify(PANEL) } }, seen),
    });
    expect(result.trace.path).toBe("transcript-panel");
    expect(result.segments).toHaveLength(2);
    expect(seen).toHaveLength(2);
  });

  it("falls back to the caption track when the panel call fails", async () => {
    const result = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({
        "https://www.youtube.com/watch": { body: WATCH_HTML },
        "https://www.youtube.com/youtubei/v1/get_transcript": { status: 400, body: "{}" },
        "https://www.youtube.com/api/timedtext": { body: JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 900, segs: [{ utf8: "track text" }] }] }) },
      }),
    });
    expect(result.trace.path).toBe("caption-track");
    expect(result.segments).toEqual([{ startMs: 0, endMs: 900, text: "track text" }]);
  });

  it("refuses a bad id before any request and reports a captcha as challenged", async () => {
    const seen: string[] = [];
    await expect(fetchPublicTranscript({ videoId: "../etc" }, { fetch: fakeFetch({}, seen) })).rejects.toMatchObject({ reason: "bad-video-id" });
    expect(seen).toEqual([]);
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({ "https://www.youtube.com/watch": { status: 429, url: "https://www.google.com/sorry/index", body: "" } }),
    })).rejects.toBeInstanceOf(PublicTranscriptError);
  });

  it("never calls the Android app client path unless allowAppClient is set", async () => {
    const routes = {
      "https://www.youtube.com/watch": { body: WATCH_HTML },
      "https://www.youtube.com/youtubei/v1/get_transcript": { status: 400, body: "{}" },
      "https://www.youtube.com/api/timedtext": { body: "" },
      "https://www.youtube.com/youtubei/v1/player": { body: "{}" },
    };
    const seen: string[] = [];
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch: fakeFetch(routes, seen) })).rejects.toBeInstanceOf(PublicTranscriptError);
    expect(seen.some((url) => url.includes("/youtubei/v1/player"))).toBe(false);
    const viaProvider: string[] = [];
    await publicTranscriptProvider({ fetch: fakeFetch(routes, viaProvider) }).fetch({ videoId: "abcdefghijk" }).catch(() => null);
    expect(viaProvider.some((url) => url.includes("/youtubei/v1/player"))).toBe(false);
    const optedIn: string[] = [];
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch: fakeFetch(routes, optedIn), allowAppClient: true })).rejects.toBeInstanceOf(PublicTranscriptError);
    expect(optedIn.some((url) => url.includes("/youtubei/v1/player"))).toBe(true);
  });

  it("the provider returns null when the video has no transcript, so the registry moves on", async () => {
    const provider = publicTranscriptProvider({ fetch: fakeFetch({ "https://www.youtube.com/watch": { body: "<html></html>" } }) });
    expect(await provider.available({ videoId: "abcdefghijk" })).toBe(true);
    expect(await provider.available({ videoId: "nope" })).toBe(false);
    expect(await provider.fetch({ videoId: "abcdefghijk" })).toBeNull();
  });
});

const PANEL_URL = "https://www.youtube.com/youtubei/v1/get_transcript";
const TRACK_URL = "https://www.youtube.com/api/timedtext";
const PLAYER_URL = "https://www.youtube.com/youtubei/v1/player";
const TRACK_JSON = JSON.stringify({ events: [{ tStartMs: 0, dDurationMs: 900, segs: [{ utf8: "track text" }] }] });
const CONSENT_HTML = "<!doctype html><html><body>Before you continue</body></html>";

function watchHtmlWithTrack(baseUrl: string): string {
  return WATCH_HTML.replace("https://www.youtube.com/api/timedtext?v=abcdefghijk\\u0026lang=en", baseUrl);
}

function endlessStream(chunk: Uint8Array, onCancel: () => void): ReadableStream<Uint8Array> {
  return new ReadableStream({ pull: (controller) => controller.enqueue(chunk), cancel: onCancel }, { highWaterMark: 0 });
}

function hangingFetch(hangOn: string, routes: Parameters<typeof fakeFetch>[0]): FetchLike {
  const rest = fakeFetch(routes);
  return (url, init) => url.startsWith(hangOn)
    ? new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal?.reason)))
    : rest(url, init);
}

describe("fetchPublicTranscript failure handling", () => {
  it("falls through when a path answers 200 with HTML instead of JSON", async () => {
    const result = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [PANEL_URL]: { body: CONSENT_HTML }, [TRACK_URL]: { body: TRACK_JSON } }),
    });
    expect(result.trace.path).toBe("caption-track");
    expect(result.trace.tried[0]).toEqual({ path: "transcript-panel", status: 200, segments: 0, failure: "parse" });
  });

  it("records a parse failure on every path and throws only PublicTranscriptError", async () => {
    const error = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [PANEL_URL]: { body: CONSENT_HTML }, [TRACK_URL]: { body: CONSENT_HTML }, [PLAYER_URL]: { body: CONSENT_HTML } }),
      allowAppClient: true,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PublicTranscriptError);
    expect((error as PublicTranscriptError).reason).toBe("page-shape");
    expect((error as PublicTranscriptError).tried.map((entry) => [entry.path, entry.failure])).toEqual([
      ["transcript-panel", "parse"],
      ["caption-track", "parse"],
      ["app-player-caption-track", "parse"],
    ]);
  });

  it("survives JSON of the wrong shape on every path", async () => {
    const odd = JSON.stringify({ events: 7, captions: { playerCaptionsTracklistRenderer: { captionTracks: { baseUrl: 1 } } }, actions: [null, { transcriptSegmentRenderer: { snippet: { runs: "x" } } }] });
    const error = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [PANEL_URL]: { body: odd }, [TRACK_URL]: { body: odd }, [PLAYER_URL]: { body: odd } }),
      allowAppClient: true,
    }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason: "page-shape" });
    expect((error as PublicTranscriptError).tried.map((entry) => entry.segments)).toEqual([0, 0, 0]);
  });

  it("refuses caption tracks off YouTube's hosts without requesting them", async () => {
    for (const baseUrl of ["https://evil.example/api/timedtext?v=x", "http://www.youtube.com/api/timedtext?v=x", "https://www.youtube.com.evil.example/api/timedtext", "https://user@www.youtube.com/api/timedtext"]) {
      const seen: string[] = [];
      const error = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
        fetch: fakeFetch({ "https://www.youtube.com/watch": { body: watchHtmlWithTrack(baseUrl) }, [PANEL_URL]: { status: 400, body: "{}" } }, seen),
      }).catch((caught: unknown) => caught);
      expect((error as PublicTranscriptError).tried.at(-1)).toEqual({ path: "caption-track", status: null, segments: 0, failure: "host" });
      expect(seen.every((url) => url.startsWith("https://www.youtube.com/"))).toBe(true);
      expect(seen.some((url) => url.includes("timedtext"))).toBe(false);
    }
  });

  it("allows only https on www.youtube.com, resolving relative track URLs there", () => {
    expect(allowedUrl("/api/timedtext?v=x")?.toString()).toBe("https://www.youtube.com/api/timedtext?v=x");
    expect(allowedUrl("https://www.youtube.com/api/timedtext")).not.toBeNull();
    expect(allowedUrl("https://youtube.com.evil.example/")).toBeNull();
    expect(allowedUrl("file:///etc/passwd")).toBeNull();
    expect(allowedUrl("https://169.254.169.254/latest")).toBeNull();
  });

  it("caps the watch page body and stops reading the stream", async () => {
    let cancelled = false;
    const fetch: FetchLike = async (url) => ({
      ok: true, status: 200, url,
      body: endlessStream(new Uint8Array(1024 * 1024), () => { cancelled = true; }),
      text: async () => { throw new Error("should stream"); },
    });
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch })).rejects.toMatchObject({ reason: "too-large" });
    expect(cancelled).toBe(true);
  });

  it("caps JSON answers by declared length and by text size, then falls through", async () => {
    const routes = fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [TRACK_URL]: { body: "x".repeat(MAX_JSON_BYTES + 1) } });
    const fetch: FetchLike = async (url, init) => url.startsWith(PANEL_URL)
      ? { ok: true, status: 200, url, headers: { get: (name) => (name === "content-length" ? String(MAX_JSON_BYTES + 1) : null) }, text: async () => { throw new Error("should not read"); } }
      : routes(url, init);
    const error = await fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch }).catch((caught: unknown) => caught);
    expect((error as PublicTranscriptError).tried.map((entry) => entry.failure)).toEqual(["too-large", "too-large"]);
    expect(MAX_PAGE_BYTES).toBeGreaterThan(MAX_JSON_BYTES);
  });

  it("times out a hung path and moves on to the next one", async () => {
    const result = await fetchPublicTranscript({ videoId: "abcdefghijk" }, {
      fetch: hangingFetch(PANEL_URL, { "https://www.youtube.com/watch": { body: WATCH_HTML }, [TRACK_URL]: { body: TRACK_JSON } }),
      timeoutMs: 20,
    });
    expect(result.trace.path).toBe("caption-track");
    expect(result.trace.tried[0]).toMatchObject({ path: "transcript-panel", failure: "timeout" });
  });

  it("reports a hung watch page as a timeout and a broken connection as network", async () => {
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch: hangingFetch("https://www.youtube.com/watch", {}), timeoutMs: 20 })).rejects.toMatchObject({ reason: "timeout" });
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk" }, { fetch: async () => { throw new TypeError("fetch failed"); } })).rejects.toMatchObject({ reason: "network" });
  });

  it("stops at once with aborted when the caller cancels", async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const routes = fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [TRACK_URL]: { body: TRACK_JSON } }, seen);
    const fetch: FetchLike = (url, init) => {
      if (!url.startsWith(PANEL_URL)) return routes(url, init);
      seen.push(url);
      controller.abort();
      return Promise.reject(new DOMException("aborted", "AbortError"));
    };
    await expect(fetchPublicTranscript({ videoId: "abcdefghijk", signal: controller.signal }, { fetch })).rejects.toMatchObject({ reason: "aborted" });
    expect(seen.some((url) => url.includes("timedtext"))).toBe(false);
  });

  it("joins the caller's signal into every request", async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const routes = fakeFetch({ "https://www.youtube.com/watch": { body: WATCH_HTML }, [PANEL_URL]: { body: JSON.stringify(PANEL) } });
    await fetchPublicTranscript({ videoId: "abcdefghijk", signal: controller.signal }, {
      fetch: (url, init) => {
        if (init?.signal) signals.push(init.signal);
        return routes(url, init);
      },
    });
    expect(signals).toHaveLength(2);
    controller.abort();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});

describe("module", () => {
  it("loads under plain type stripping, as the server and the M0 probe run it", () => {
    const file = fileURLToPath(new URL("./youtube-public-transcript.ts", import.meta.url));
    const run = spawnSync(process.execPath, ["--experimental-strip-types", "--no-warnings", "-e", `await import(${JSON.stringify(file)})`], { encoding: "utf8" });
    expect(run.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/);
    expect(run.status).toBe(0);
  });
});
