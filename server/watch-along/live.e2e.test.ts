// Live commentary through the real server and a fake engine (plan Task 12):
// a pasted transcript, playhead reports past the first window, and one
// comment lands in the watch thread as Chibi's message, stamped with the
// window's second and shown only after code checked it. The prompt never
// becomes a message in the thread, the call is one ledger turn, and no
// transcript text reaches server.log.
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";

const promptsPath = join(mkdtempSync(join(tmpdir(), "watch-prompts-")), "prompts.ndjson");
let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, ...CHIBITEK_SIGNED_IN, FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_PROMPTS: promptsPath });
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
  const ledger = () => {
    const dir = join(fixture.info.dataDir, "usage");
    const rows: Array<{ threadId?: string; model?: string; source?: string; failover?: boolean; trigger?: { kind?: string } }> = [];
    let names: string[] = [];
    try { names = readdirSync(dir); } catch { names = []; }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) continue;
      for (const line of readFileSync(join(dir, name), "utf8").split("\n")) {
        if (line) rows.push(JSON.parse(line));
      }
    }
    return rows.filter((row) => !row.failover && !row.source);
  };
  await expect.poll(() => {
    const rows = ledger().map((row) => ({ threadId: row.threadId, model: row.model, trigger: row.trigger?.kind }));
    const mine = rows.filter((row) => row.threadId === threadId);
    const others = rows.filter((row) => row.threadId !== threadId);
    if (others.length) console.info(`watch-along counted turns outside this thread: ${JSON.stringify(others)}`);
    return mine.length === 1 ? "one" : JSON.stringify(rows);
  }, { timeout: 20_000 }).toBe("one");

  // FAKE_CLAUDE_DUMP keeps one launch. A later Chief incident replaces it.
  const prompts = readFileSync(promptsPath, "utf8").trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as { message?: { content?: string } })
    .map((prompt) => prompt.message?.content ?? "")
    .filter((text) => text.includes("<transcript>"));
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain("zulu0 yankee0");
  expect(prompts[0]).not.toContain("zulu7");
  expect(readFileSync(fixture.info.logPath, "utf8")).not.toContain("zulu0");

  const state = (await api("GET", `/api/watch-along/state?botId=${botId}&threadId=${threadId}`)).body;
  expect(state).toMatchObject({ transcript: { source: "pasted" }, budget: { used: { liveCalls: 1 } }, hipaa: false });
}, 60_000);
