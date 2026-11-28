// The end of a watch session through the real server, the fake engine and a
// loopback fake Nexus (plan Task 14, A7): the summary shows in the thread
// once checked, Nexus gets exactly one record with the video id and
// timestamps and no transcript, the summary turn writes no outcome of its
// own, and a second end writes nothing again.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";
import { startFakeNexus } from "../testing/fake-nexus-mcp-server.ts";

const SUMMARY = [
  "## Features",
  "- An agent kit that scaffolds a worker with one command",
  "## Enable in our stack",
  "- Agent kit worker | Spark box | small",
  "## Notes",
  "The setup held up; the cost claim did not.",
].join("\n");

let nexus: Awaited<ReturnType<typeof startFakeNexus>>;
let fixture: VerificationServer;
beforeAll(async () => {
  nexus = await startFakeNexus();
  fixture = await launchVerificationServer(
    {
      ...process.env,
      ...CHIBITEK_SIGNED_IN,
      FAKE_CLAUDE_TOOL_CALLS: "[]",
      FAKE_CLAUDE_REPLIES: JSON.stringify([SUMMARY]),
      FAKE_CLAUDE_REPLY_STATE: join(mkdtempSync(join(tmpdir(), "watch-summary-")), "replies"),
    },
    undefined, undefined, undefined, undefined, undefined, [], undefined, undefined, undefined,
    nexus.url,
  );
});
afterAll(async () => {
  await fixture?.close();
  await nexus?.close();
});

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(fixture.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: fixture.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

async function until<T>(read: () => Promise<T | undefined> | T | undefined, ms = 30_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((done) => setTimeout(done, 200));
  }
}

it("A7: shows one summary and saves one Nexus record, and a second end writes nothing", async () => {
  const { botId, threadId } = (await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 })).body;
  await api("POST", "/api/watch-along/transcript", { botId, threadId, pasted: "0:00\nsecret transcript words here" });

  const ended = await api("POST", "/api/watch-along/end", { botId, threadId, atMs: 212_000 });
  expect(ended).toMatchObject({ status: 200, body: { summary: { status: "writing" } } });

  const summary = await until(async () => {
    const { messages } = (await api("GET", `/api/threads/${threadId}/messages`)).body;
    return messages.find((message: any) => message.watch?.kind === "summary" && message.watch.shown);
  });
  expect(summary.text).toContain("## Enable in our stack\n- Agent kit worker | Spark box | small");
  expect(summary.watch).toMatchObject({ atMs: 212_000 });

  const state = await until(async () => {
    const body = (await api("GET", `/api/watch-along/state?botId=${botId}&threadId=${threadId}`)).body;
    return body.summary?.status === "done" ? body : undefined;
  });
  expect(state.summary).toEqual({ status: "done", nexus: "saved" });

  const record = await until(() => nexus.memories.find((memory) => memory.title === "Watch-Along: YouTube video dQw4w9WgXcQ"));
  expect(record.content).toContain("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  expect(record.content).toContain("Watched to 3:32.");
  expect(record.content).toContain("Agent kit worker | Spark box | small");
  expect(record.content).not.toContain("secret transcript words");
  expect(record.tags).toContain("watch-along");
  expect(record.write_source).toMatchObject({ thread_id: threadId, scope: "work" });

  const again = await api("POST", "/api/watch-along/end", { botId, threadId, atMs: 212_000 });
  expect(again.body.summary).toEqual({ status: "done", nexus: "saved" });
  await new Promise((done) => setTimeout(done, 1_500));
  const watchRecords = nexus.memories.filter((memory) => memory.write_source?.thread_id === threadId);
  expect(watchRecords).toHaveLength(1);
});
