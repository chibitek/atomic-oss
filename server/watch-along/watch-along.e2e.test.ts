// Watch-Along transcript wiring through the real server (plan Task 8): a
// watch thread opens on Chibi, the switches report what they come to, and
// with the public page switched off a session never reaches YouTube (A4b)
// and falls back to metadata mode.
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";

let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, ...CHIBITEK_SIGNED_IN }); });
afterAll(async () => { await fixture?.close(); });

async function api(method: string, path: string, body?: unknown, server = fixture) {
  const response = await fetch(server.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: server.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

it("opens a watch thread on Chibi and shows it on the wire", async () => {
  const created = await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 42 });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { bots } = (await api("GET", "/api/bots")).body;
  const chibi = bots.find((bot: any) => bot.builtin === "chibi");
  expect(created.body.botId).toBe(chibi.id);
  expect(chibi.threadId).toBe(created.body.threadId);
  expect(chibi.tasks.find((task: any) => task.threadId === created.body.threadId)).toMatchObject({ kind: "watch", watch: { videoId: "dQw4w9WgXcQ", startS: 42 } });
});

it("refuses every Watch-Along route on a computer not enrolled in Chibitek, and opens no thread", async () => {
  const bare = await launchVerificationServer();
  try {
    expect((await api("GET", "/api/config", undefined, bare)).body.watchAlong).toEqual({ access: false });
    const refused = { error: "Watch-Along is not available on this computer" };
    expect(await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 }, bare)).toEqual({ status: 403, body: refused });
    expect(await api("GET", "/api/watch-along/settings", undefined, bare)).toEqual({ status: 403, body: refused });
    const chibi = (await api("GET", "/api/bots", undefined, bare)).body.bots.find((bot: any) => bot.builtin === "chibi");
    expect(chibi.tasks.some((task: any) => task.kind === "watch")).toBe(false);
  } finally {
    await bare.close();
  }
});

it("A4b: with publicTranscript off, the session never tries the page and says why it has no transcript", async () => {
  const saved = await api("PUT", "/api/watch-along/settings", { publicTranscript: false });
  expect(saved.status, JSON.stringify(saved.body)).toBe(200);
  expect(saved.body.settings).toEqual({ publicTranscript: false });
  const created = await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
  const transcript = await api("POST", "/api/watch-along/transcript", { botId: created.body.botId, threadId: created.body.threadId });
  expect(transcript).toEqual({
    status: 200,
    body: {
      source: "none", label: "No transcript for this video, so comments are limited.", segments: 0,
      attempts: [{ id: "public-transcript", outcome: "disabled" }, { id: "on-device", outcome: "unavailable" }, { id: "pasted", outcome: "unavailable" }],
    },
  });
  const counts = (await api("GET", "/api/watch-along/settings")).body.counts;
  expect(counts).toEqual({ sessions: 1, bySource: { none: 1 }, attempts: { "public-transcript": { disabled: 1 }, "on-device": { unavailable: 1 }, pasted: { unavailable: 1 } }, speechFailures: {} });
});

it("A4b: on a Mac that can hear the player, on-device speech takes over and its words arrive live", async () => {
  const created = await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
  const thread = { botId: created.body.botId, threadId: created.body.threadId };
  const transcript = await api("POST", "/api/watch-along/transcript", { ...thread, onDevice: true });
  expect(transcript.body).toMatchObject({ source: "on-device", label: "Transcript from speech recognition on this Mac", segments: 0 });
  const heard = await api("POST", "/api/watch-along/live-transcript", { ...thread, segments: [{ startMs: 2_000, endMs: 4_500, text: "never logged" }] });
  expect(heard).toEqual({ status: 200, body: { segments: 1 } });

  expect((await api("PUT", "/api/watch-along/settings", { onDeviceSpeech: false })).body.effective).toMatchObject({ onDeviceSpeech: false });
  const stopped = await api("POST", "/api/watch-along/live-transcript", { ...thread, segments: [{ startMs: 5_000, endMs: 6_000, text: "more" }] });
  expect(stopped).toMatchObject({ status: 409, body: { stop: "switched-off" } });
  expect((await api("POST", "/api/watch-along/transcript", { ...thread, onDevice: true })).body.source).toBe("none");
  expect((await api("PUT", "/api/watch-along/settings", { onDeviceSpeech: true })).status).toBe(200);
});

it("refuses a transcript for a thread that is not a watch thread", async () => {
  const { bots } = (await api("GET", "/api/bots")).body;
  const chibi = bots.find((bot: any) => bot.builtin === "chibi");
  const plain = chibi.tasks.find((task: any) => task.kind !== "watch");
  expect((await api("POST", "/api/watch-along/transcript", { botId: chibi.id, threadId: plain.threadId })).status).toBe(404);
});
