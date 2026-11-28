import { describe, expect, it, vi } from "vitest";

import { appClientEnabled, resolveTranscript, sourceEnabled, type TranscriptProvider, type TranscriptSourceId } from "./transcript-sources.ts";

const signedIn = { hipaa: false, chibitekSignedIn: true };
const request = { videoId: "dQw4w9WgXcQ" };

function provider(id: TranscriptSourceId, behaviour: "segments" | "empty" | "throw" | "unavailable" = "segments"): TranscriptProvider & { fetch: ReturnType<typeof vi.fn> } {
  return {
    id,
    available: () => behaviour !== "unavailable",
    fetch: vi.fn(async () => {
      if (behaviour === "throw") throw new Error("broken");
      if (behaviour === "empty") return null;
      return { source: id, segments: [{ startMs: 0, endMs: 1000, text: `from ${id}` }] };
    }),
  };
}

describe("sourceEnabled", () => {
  it("turns a source off when any layer says false, and off wins", () => {
    expect(sourceEnabled("public-transcript", {}, signedIn)).toBe(true);
    for (const layer of ["settings", "managed", "remote"] as const) {
      expect(sourceEnabled("public-transcript", { [layer]: { publicTranscript: false } }, signedIn)).toBe(false);
    }
    expect(sourceEnabled("public-transcript", { settings: { publicTranscript: true }, remote: { publicTranscript: false } }, signedIn)).toBe(false);
  });

  it("keeps the public page off for people not signed in with Chibitek unless turned on", () => {
    const guest = { hipaa: false, chibitekSignedIn: false };
    expect(sourceEnabled("public-transcript", {}, guest)).toBe(false);
    expect(sourceEnabled("public-transcript", { managed: { publicTranscript: true } }, guest)).toBe(true);
    expect(sourceEnabled("on-device", {}, guest)).toBe(true);
  });

  it("skips every network source in HIPAA mode, even when turned on", () => {
    const hipaa = { hipaa: true, chibitekSignedIn: true };
    expect(sourceEnabled("public-transcript", { settings: { publicTranscript: true } }, hipaa)).toBe(false);
    expect(sourceEnabled("owned-captions", {}, hipaa)).toBe(false);
    expect(sourceEnabled("on-device", {}, hipaa)).toBe(true);
    expect(sourceEnabled("pasted", {}, hipaa)).toBe(true);
  });
});

describe("appClientEnabled (decision of Oct 13, 2026)", () => {
  const guest = { hipaa: false, chibitekSignedIn: false };

  it("is on by default for Chibitek-signed-in people", () => {
    expect(appClientEnabled({}, signedIn)).toBe(true);
  });

  it("stays off for everyone else, even when a layer says true", () => {
    expect(appClientEnabled({}, guest)).toBe(false);
    for (const layer of ["settings", "managed", "remote"] as const) {
      expect(appClientEnabled({ [layer]: { publicTranscript: true, allowAppClient: true } }, guest)).toBe(false);
    }
  });

  it("turns off when any layer says false, and off wins", () => {
    for (const layer of ["settings", "managed", "remote"] as const) {
      expect(appClientEnabled({ [layer]: { allowAppClient: false } }, signedIn)).toBe(false);
    }
    expect(appClientEnabled({ settings: { allowAppClient: true }, managed: { allowAppClient: false } }, signedIn)).toBe(false);
  });

  it("follows the public page switch and HIPAA mode", () => {
    expect(appClientEnabled({ remote: { publicTranscript: false } }, signedIn)).toBe(false);
    expect(appClientEnabled({}, { hipaa: true, chibitekSignedIn: true })).toBe(false);
  });
});

describe("resolveTranscript", () => {
  it("tries the public page before on-device speech (decision 1)", async () => {
    const pub = provider("public-transcript");
    const local = provider("on-device");
    const outcome = await resolveTranscript([local, pub], request, () => ({}), signedIn);
    expect(outcome.source).toBe("public-transcript");
    expect(local.fetch).not.toHaveBeenCalled();
  });

  it("falls back to on-device speech when the public page is empty, fails or is switched off", async () => {
    for (const behaviour of ["empty", "throw"] as const) {
      const outcome = await resolveTranscript([provider("public-transcript", behaviour), provider("on-device")], request, () => ({}), signedIn);
      expect(outcome.source).toBe("on-device");
      expect(outcome.attempts[0]).toEqual({ id: "public-transcript", outcome: behaviour === "empty" ? "empty" : "failed" });
    }
    const pub = provider("public-transcript");
    const outcome = await resolveTranscript([pub, provider("on-device")], request, () => ({ remote: { publicTranscript: false } }), signedIn);
    expect(outcome.source).toBe("on-device");
    expect(pub.fetch).not.toHaveBeenCalled();
  });

  it("reads the kill switch before each provider, so a flip holds without a restart", async () => {
    let off = false;
    const pub = provider("public-transcript");
    const read = () => ({ settings: { publicTranscript: !off } });
    expect((await resolveTranscript([pub], request, read, signedIn)).source).toBe("public-transcript");
    off = true;
    expect((await resolveTranscript([pub], request, read, signedIn)).source).toBe("none");
    expect(pub.fetch).toHaveBeenCalledTimes(1);
  });

  it("reports none with every attempt when nothing has a transcript", async () => {
    const outcome = await resolveTranscript(
      [provider("owned-captions", "unavailable"), provider("public-transcript", "empty"), provider("on-device", "unavailable"), provider("pasted", "unavailable")],
      request,
      () => ({}),
      signedIn,
    );
    expect(outcome).toEqual({
      result: null,
      source: "none",
      attempts: [
        { id: "owned-captions", outcome: "unavailable" },
        { id: "public-transcript", outcome: "empty" },
        { id: "on-device", outcome: "unavailable" },
        { id: "pasted", outcome: "unavailable" },
      ],
    });
  });

  it("uses a live source that has no segments yet, but not an empty finished one", async () => {
    const live: TranscriptProvider = { id: "on-device", available: () => true, fetch: async () => ({ source: "on-device", segments: [], live: true }) };
    const finished: TranscriptProvider = { id: "on-device", available: () => true, fetch: async () => ({ source: "on-device", segments: [] }) };
    expect((await resolveTranscript([provider("public-transcript", "empty"), live], request, () => ({}), signedIn)).source).toBe("on-device");
    expect((await resolveTranscript([finished], request, () => ({}), signedIn)).attempts).toEqual([{ id: "on-device", outcome: "empty" }]);
  });
});
