import { describe, expect, it, vi } from "vitest";

import { IFRAME_API_URL, loadIframeApi, PLAYER_HOST, playerErrorMessage, playerOptions, type YouTubeNamespace } from "./youtube-iframe.ts";

function fakeDocument() {
  const scripts: Array<{ src?: string; async?: boolean; onerror?: () => void }> = [];
  return {
    scripts,
    doc: {
      createElement: () => ({}) as HTMLScriptElement,
      head: { appendChild: (node: { src?: string }) => scripts.push(node) },
    } as unknown as Pick<Document, "createElement" | "head">,
  };
}

const Player = vi.fn() as unknown as YouTubeNamespace["Player"];

describe("loadIframeApi", () => {
  it("adds the official API script once and resolves when YouTube calls back", async () => {
    const win: { YT?: Partial<YouTubeNamespace>; onYouTubeIframeAPIReady?: () => void } = {};
    const earlier = vi.fn();
    win.onYouTubeIframeAPIReady = earlier;
    const { doc, scripts } = fakeDocument();
    const first = loadIframeApi(win, doc);
    const second = loadIframeApi(win, doc);
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(IFRAME_API_URL);
    win.YT = { Player };
    win.onYouTubeIframeAPIReady?.();
    await expect(first).resolves.toEqual({ Player });
    expect(second).toBe(first);
    expect(earlier).toHaveBeenCalledTimes(1);
    expect(await loadIframeApi(win, doc)).toEqual({ Player });
  });

  it("forgets a failed load so the next open tries again", async () => {
    const win: { YT?: Partial<YouTubeNamespace>; onYouTubeIframeAPIReady?: () => void } = {};
    const { doc, scripts } = fakeDocument();
    const failed = loadIframeApi(win, doc);
    scripts[0].onerror?.();
    await expect(failed).rejects.toThrow("The YouTube player could not be reached.");
    loadIframeApi(win, doc).catch(() => undefined);
    expect(scripts).toHaveLength(2);
    scripts[1].onerror?.();
  });
});

describe("playerOptions", () => {
  it("embeds from youtube-nocookie with the start time and the page origin", () => {
    const onStateChange = vi.fn();
    const options = playerOptions({ videoId: "dQw4w9WgXcQ", startS: 90 }, "http://127.0.0.1:8799", { onStateChange });
    expect(options).toMatchObject({
      host: PLAYER_HOST,
      videoId: "dQw4w9WgXcQ",
      playerVars: { start: 90, playsinline: 1, rel: 0, enablejsapi: 1, origin: "http://127.0.0.1:8799" },
    });
    expect(options.playerVars).not.toHaveProperty("controls");
    options.events.onStateChange({ data: 1 });
    expect(onStateChange).toHaveBeenCalledWith(1);
    expect(() => options.events.onError({ data: 150 })).not.toThrow();
  });
});

describe("playerErrorMessage", () => {
  it("gives one sentence per error, error 153 included", () => {
    for (const code of [2, 5, 100, 101, 150, 153, 999]) {
      const message = playerErrorMessage(code);
      expect(message.match(/[.!?]/g)).toHaveLength(1);
    }
    expect(playerErrorMessage(153)).toContain("could not confirm where it is running");
  });
});
