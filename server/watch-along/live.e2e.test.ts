// Live commentary through the real server and a fake engine (plan Task 12):
// a pasted transcript, playhead reports past the first window, and one
// comment lands in the watch thread as Chibi's message, stamped with the
// window's second and shown only after code checked it. The prompt never
// becomes a message in the thread, the call is one ledger turn, and no
// transcript text reaches server.log.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";

let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, ...CHIBITEK_SIGNED_IN, FAKE_CLAUDE_TOOL_CALLS: "[]" });
  // Chibitek-signed-in turns the public page on; keep these sessions off YouTube.
  await api("PUT", "/api/watch-along/settings", { publicTranscript: false });
});
afterAll(async () => { await fixture?.close(); });

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(fixture.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: fixture.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

const PASTED = Array.from({ length: 12 }, (_, n) => `0:${String(n * 5).padStart(2, "0")}\nzulu${n} yankee${n} xray${n} whiskey${n} victor${n}${n % 5 === 4 ? "." : ""}`).join("\n");
const today = new Date().toISOString().slice(0, 10);
const turns = async () => (await api("GET", `/api/usage?from=${today}&to=${today}`)).body.total?.turns ?? 0;

async function until<T>(read: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 200));
  }
}

it("comments on a watched window through Chibi's own turn, stamped and checked", async () => {
  const { botId, threadId } = (await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 })).body;
  const transcript = await api("POST", "/api/watch-along/transcript", { botId, threadId, pasted: PASTED });
  expect(transcript.body).toMatchObject({ source: "pasted", label: "Transcript you pasted", segments: 12 });
  const before = await turns();

  for (let positionMs = 0; positionMs <= 26_000; positionMs += 2_000) {
    const state = await api("POST", "/api/watch-along/playback", { botId, threadId, positionMs, rate: 1, playing: true });
    expect(state.status).toBe(200);
  }

  const comment = await until(async () => {
    const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
    return messages.find((message: any) => message.role === "bot" && message.kind === "text" && message.watch?.shown);
  });
  expect(comment).toMatchObject({ text: "hello from fake claude", watch: { kind: "comment", atMs: 0, windowStartMs: 0, windowEndMs: 25_000, shown: true } });

  const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
  expect(messages.filter((message: any) => message.role === "user")).toEqual([]);
  await until(async () => (await turns()) > before ? true : undefined);
  expect(await turns()).toBe(before + 1);

  const sent = JSON.stringify(JSON.parse(readFileSync(fixture.fixtureDumpPath, "utf8")).prompt);
  expect(sent).toContain("<transcript>");
  expect(sent).toContain("zulu0 yankee0");
  expect(sent).not.toContain("zulu7");
  expect(readFileSync(fixture.info.logPath, "utf8")).not.toContain("zulu0");

  const state = (await api("GET", `/api/watch-along/state?botId=${botId}&threadId=${threadId}`)).body;
  expect(state).toMatchObject({ transcript: { source: "pasted" }, budget: { used: { liveCalls: 1 } }, hipaa: false });
});
