import { describe, expect, it, vi } from "vitest";

import { killSwitchInputs, managedLayer, REMOTE_FLAGS_URL, RemoteFlags, remoteLayer, switchLayer, type RemoteFetch } from "./kill-switches.ts";

const answer = (status: number, body = ""): Awaited<ReturnType<RemoteFetch>> => ({ ok: status < 400, status, text: async () => body });

describe("switchLayer and managedLayer", () => {
  it("keeps only the known switches with boolean values", () => {
    expect(switchLayer({ publicTranscript: false, allowAppClient: true, onDeviceSpeech: false, other: false, ownedCaptions: false })).toEqual({ publicTranscript: false, allowAppClient: true, onDeviceSpeech: false });
    expect(switchLayer({ publicTranscript: "false" })).toEqual({});
    for (const raw of [null, undefined, [], "off", 0]) expect(switchLayer(raw)).toEqual({});
  });

  it("lets the remote flag turn switches off but never on", () => {
    expect(remoteLayer({ publicTranscript: true, allowAppClient: false })).toEqual({ allowAppClient: false });
    expect(remoteLayer({ publicTranscript: true })).toEqual({});
    expect(remoteLayer({ onDeviceSpeech: false })).toEqual({ onDeviceSpeech: false });
  });

  it("maps MDM on and off to true and false, and unset to no opinion", () => {
    expect(managedLayer({ publicTranscript: "off", appClient: "on", onDeviceSpeech: "off" })).toEqual({ publicTranscript: false, allowAppClient: true, onDeviceSpeech: false });
    expect(managedLayer({ publicTranscript: null, appClient: null, onDeviceSpeech: null })).toEqual({});
  });

  it("copies each layer so a caller cannot change the source", () => {
    const settings = { publicTranscript: true };
    const inputs = killSwitchInputs({ settings, managed: {}, remote: {} });
    inputs.settings!.publicTranscript = false;
    expect(settings.publicTranscript).toBe(true);
  });
});

describe("RemoteFlags", () => {
  it("lives next to the update feed", () => {
    expect(REMOTE_FLAGS_URL).toMatch(/^https:\/\/updates\.example\.invalid\/atomic-updates\/atomic\/[^/]+\/flags\/watch-along\.json$/);
  });

  it("reads the document, refuses redirects and caches it for five minutes", async () => {
    let now = 1_000;
    const fetch = vi.fn<RemoteFetch>(async () => answer(200, JSON.stringify({ publicTranscript: false })));
    const flags = new RemoteFlags(fetch, "https://flags.test/watch.json", () => now);
    expect(flags.current()).toEqual({});
    await flags.refresh();
    expect(flags.current()).toEqual({ publicTranscript: false });
    expect(fetch.mock.calls[0][1]).toMatchObject({ redirect: "error", headers: { accept: "application/json" } });
    now += 60_000;
    await flags.refresh();
    expect(fetch).toHaveBeenCalledTimes(1);
    await flags.refresh(true);
    expect(fetch).toHaveBeenCalledTimes(2);
    now += 5 * 60_000;
    await flags.refresh();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it("treats a missing document as no opinion", async () => {
    const responses = [answer(200, JSON.stringify({ publicTranscript: false })), answer(404)];
    const flags = new RemoteFlags(async () => responses.shift()!, "https://flags.test/watch.json");
    await flags.refresh(true);
    await flags.refresh(true);
    expect(flags.current()).toEqual({});
  });

  it("keeps the last answer when the document cannot be read", async () => {
    const responses: Array<() => Promise<Awaited<ReturnType<RemoteFetch>>>> = [
      async () => answer(200, JSON.stringify({ allowAppClient: false })),
      async () => answer(500),
      async () => { throw new TypeError("fetch failed"); },
      async () => answer(200, "{not json"),
      async () => answer(200, " ".repeat(17 * 1024)),
    ];
    const flags = new RemoteFlags(() => responses.shift()!(), "https://flags.test/watch.json");
    for (let i = 0; i < 5; i += 1) await flags.refresh(true);
    expect(flags.current()).toEqual({ allowAppClient: false });
  });

  it("stops reading a streamed document past its cap", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(8 * 1024)), cancel: () => { cancelled = true; } }, { highWaterMark: 0 });
    const flags = new RemoteFlags(async () => ({ ok: true, status: 200, body, text: async () => { throw new Error("should stream"); } }), "https://flags.test/watch.json");
    await flags.refresh(true);
    expect(cancelled).toBe(true);
    expect(flags.current()).toEqual({});
  });
});
