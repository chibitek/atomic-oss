import { beforeEach, expect, it, vi } from "vitest";

import { Speaker } from "./index";

class FakeAudio {
  static latest: FakeAudio | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(async () => {});
  constructor() { FakeAudio.latest = this; }
}

const synths: Array<{ signal?: AbortSignal; respond: (response: Response) => void }> = [];

beforeEach(() => {
  FakeAudio.latest = null;
  synths.length = 0;
  vi.restoreAllMocks();
  vi.stubGlobal("Audio", FakeAudio);
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice-test");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.stubGlobal("fetch", vi.fn((input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith("/prepare")) return Promise.resolve(Response.json({ ready: true, utterances: ["One.", "Two.", "Three."] }));
    return new Promise<Response>((respond, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      synths.push({ signal: init?.signal ?? undefined, respond });
    });
  }));
});

it("aborts the prefetched clip when a block fails to render", async () => {
  const speaker = new Speaker();
  const speaking = speaker.speak("One. Two. Three.");
  await vi.waitFor(() => expect(synths.length).toBeGreaterThan(1));
  synths[0]!.respond(Response.json({ error: "voice exploded" }, { status: 500 }));
  await speaking;
  expect(speaker.state).toEqual({ status: "idle", error: "voice exploded" });
  expect(synths.slice(1).every((synth) => synth.signal?.aborted)).toBe(true);
});

it("aborts the prefetched clip when playback fails", async () => {
  const speaker = new Speaker();
  const speaking = speaker.speak("One. Two. Three.");
  await vi.waitFor(() => expect(synths.length).toBeGreaterThan(1));
  synths[0]!.respond(new Response(new Blob(["mp3"])));
  await vi.waitFor(() => expect(FakeAudio.latest?.onerror).toBeTruthy());
  FakeAudio.latest!.onerror!();
  await speaking;
  expect(speaker.state).toEqual({ status: "idle", error: "The generated voice clip couldn't be played." });
  expect(synths.slice(1).every((synth) => synth.signal?.aborted)).toBe(true);
});
