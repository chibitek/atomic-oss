// Watch-Along refusals through the real server (plan Task 10): a question
// with personal data (A9), and any question in HIPAA mode (A10), is refused
// before it is stored or reaches an engine, and the ledger gains no row.
import { afterAll, beforeAll, expect, it } from "vitest";
import { launchVerificationServer, type VerificationServer } from "../../scripts/control-omb.ts";
import { CHIBITEK_SIGNED_IN } from "./e2e-chibitek.ts";

let fixture: VerificationServer;
beforeAll(async () => { fixture = await launchVerificationServer({ ...process.env, ...CHIBITEK_SIGNED_IN }); });
afterAll(async () => { await fixture?.close(); });

async function api(method: string, path: string, body?: unknown) {
  const response = await fetch(fixture.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: fixture.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

const today = new Date().toISOString().slice(0, 10);
const turns = async () => (await api("GET", `/api/usage?from=${today}&to=${today}`)).body.total?.turns ?? 0;

async function watchThread() {
  const created = await api("POST", "/api/watch-along/threads", { videoId: "dQw4w9WgXcQ", startS: 0 });
  expect(created.status).toBe(200);
  return created.body as { botId: string; threadId: string };
}

it("A9: refuses a question with a date of birth and a phone number before any turn", async () => {
  const { botId, threadId } = await watchThread();
  const before = await turns();
  const sent = await api("POST", `/api/bots/${botId}/messages`, { threadId, text: "patient DOB 01/02/1980, call 555-123-4567" });
  expect(sent).toEqual({
    status: 400,
    body: { code: "watch_private_data", error: "Your question was not sent because it contains a date of birth and contains a phone number. Take that out and ask again." },
  });
  const messages = (await api("GET", `/api/threads/${threadId}/messages`)).body.messages;
  expect(messages.filter((message: any) => message.role === "user")).toEqual([]);
  expect(await turns()).toBe(before);
});

it("A10: in HIPAA mode a question in a watch thread is not sent", async () => {
  const { botId, threadId } = await watchThread();
  expect((await api("PUT", "/api/hipaa", { enabled: true })).status).toBe(200);
  try {
    const sent = await api("POST", `/api/bots/${botId}/messages`, { threadId, text: "what tool is on screen?" });
    expect(sent).toMatchObject({ status: 409, body: { code: "watch_hipaa" } });
    const messages = (await api("GET", `/api/threads/${threadId}/messages`)).body.messages;
    expect(messages.filter((message: any) => message.role === "user")).toEqual([]);
  } finally {
    await api("PUT", "/api/hipaa", { enabled: false });
  }
});
