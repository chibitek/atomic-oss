// Pause and ask through the real server and a fake engine (plan Task 13):
// the person's words become the thread's message, the engine also gets the
// paused second and the last minute of transcript, the answer is stamped,
// a frame never outlives its turn, and a question with personal data is
// refused before any turn (A9).
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";

const prompts = join(mkdtempSync(join(tmpdir(), "watch-ask-")), "prompts.ndjson");
let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, ...CHIBITEK_SIGNED_IN, FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_PROMPTS: prompts });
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

async function until<T>(read: () => Promise<T | undefined>, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 200));
  }
}

const PASTED = "0:00\nwelcome to the agent kit\n1:50\nnow run npx agent-kit init in the terminal\n3:40\nand the dashboard opens";
const FRAME = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1]).toString("base64")}`;
const today = new Date().toISOString().slice(0, 10);
const turns = async () => (await api("GET", `/api/usage?from=${today}&to=${today}`)).body.total?.turns ?? 0;

async function watchThread() {
  const { botId, threadId } = (await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 })).body;
  await api("POST", "/api/watch-along/transcript", { botId, threadId, pasted: PASTED });
  return { botId, threadId };
}

it("A5: answers a question about the paused second, with the transcript, and keeps only the question in the thread", async () => {
  const { botId, threadId } = await watchThread();
  const before = await turns();
  const asked = await api("POST", "/api/watch-along/ask", { botId, threadId, text: "What does that command do?", atMs: 222_000, frame: FRAME });
  expect(asked.status, JSON.stringify(asked.body)).toBe(202);
  expect(["sent", "no-model"]).toContain(asked.body.frame);

  const answer = await until(async () => {
    const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
    return messages.find((message: any) => message.role === "bot" && message.kind === "text");
  });
  expect(answer).toMatchObject({ watch: { kind: "answer", atMs: 222_000 } });
  const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
  expect(messages.filter((message: any) => message.role === "user")).toEqual([
    expect.objectContaining({ id: asked.body.messageId, text: "What does that command do?", watch: expect.objectContaining({ kind: "answer", atMs: 222_000, frame: asked.body.frame }) }),
  ]);

  const sent = readFileSync(prompts, "utf8");
  expect(sent).toContain("paused YouTube video dQw4w9WgXcQ at 3:42");
  expect(sent).toContain("now run npx agent-kit init in the terminal");
  expect(sent).not.toContain("welcome to the agent kit");
  expect(sent).toContain("What does that command do?");

  await until(async () => (await turns()) > before ? true : undefined);
  const attachments = join(fixture.info.dataDir, "attachments");
  await until(async () => !existsSync(attachments) || readdirSync(attachments).every((name) => !name.endsWith(".jpg")) ? true : undefined);
  expect(readFileSync(fixture.info.logPath, "utf8")).not.toContain("What does that command do?");
});

it("A9: refuses a question with personal data before any turn", async () => {
  const { botId, threadId } = await watchThread();
  const before = await turns();
  const asked = await api("POST", "/api/watch-along/ask", { botId, threadId, text: "patient DOB 01/02/1980, call 555-123-4567", atMs: 1_000, frame: FRAME });
  expect(asked).toMatchObject({ status: 400, body: { code: "watch_private_data" } });
  const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
  expect(messages).toEqual([]);
  expect(await turns()).toBe(before);
});
