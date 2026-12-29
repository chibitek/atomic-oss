// "Set a timer" through the real server: answered in the chat with no engine
// turn, listed, cancelled, and refused to bots.
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

import { launchVerificationServer, type VerificationServer } from "../scripts/control-omb.ts";

const promptsPath = join(mkdtempSync(join(tmpdir(), "timer-prompts-")), "prompts.ndjson");
let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, FAKE_CLAUDE_TOOL_CALLS: "[]", FAKE_CLAUDE_PROMPTS: promptsPath }); });
afterAll(async () => { await fixture?.close(); });

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(fixture.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: fixture.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as Record<string, any> };
}

it("sets, repeats safely, lists and cancels without a turn", async () => {
  const bots = (await api("GET", "/api/bots")).body;
  const bot = (Array.isArray(bots) ? bots : bots.bots)[0];
  const send = { text: "Set a timer for 11 minutes.", threadId: bot.threadId, sendId: "6f1d7c1e-8f0a-4c57-9a52-0b6c1de0a111" };
  const first = await api("POST", `/api/bots/${bot.id}/messages`, send);
  expect(first.status).toBeLessThan(300);
  await api("POST", `/api/bots/${bot.id}/messages`, send);

  const { timers } = (await api("GET", "/api/timers")).body;
  expect(timers).toHaveLength(1);
  expect(timers[0]).toMatchObject({ kind: "timer", durationMs: 660_000, ringingSince: null });

  const { messages } = (await api("GET", `/api/threads/${bot.threadId}/messages`)).body;
  expect(messages.slice(-2).map((m: { role: string }) => m.role)).toEqual(["user", "bot"]);
  expect(messages.at(-1).text).toMatch(/^Timer set for 11 minutes\. It rings at /);

  expect((await api("DELETE", `/api/timers/${timers[0].id}`)).body).toEqual({ timers: [] });
  expect(existsSync(promptsPath)).toBe(false);
});
