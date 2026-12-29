import { expect, it } from "vitest";
import { launchVerificationServer, runControlOmb } from "../scripts/control-omb.ts";

it("rejects empty input and recovers an unavailable model through an authorized engine", async () => {
  const fixture = await launchVerificationServer();
  const api = async <T = unknown>(method: string, path: string, body?: unknown, status = 200): Promise<T> => {
    const response = await fetch(`${fixture.info.url}${path}`, {
      method, headers: { "content-type": "application/json", origin: fixture.info.url },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json();
    expect(response.status, JSON.stringify(data)).toBe(status);
    return data as T;
  };
  try {
    const bot = (await api<{ bot: { id: string; threadId: string } }>("POST", "/api/bots", { name: "Recovery fixture",
      modelSelection: { instanceId: "ghost", model: "unavailable-fixture" } }, 201)).bot;
    await api("POST", `/api/bots/${bot.id}/messages`, { text: "   " }, 400);
    await api("POST", `/api/bots/${bot.id}/messages`, { text: "Reply to verify recovery." }, 202);
    await runControlOmb(["wait", "--bot", bot.id, "--task", bot.threadId, "--timeout", "30"],
      { env: { OPENMAUSBOT_URL: fixture.info.url } });
    const { messages } = await api<{ messages: Array<{ role: string; kind: string; text?: string }> }>("GET", `/api/threads/${bot.threadId}/messages`);
    const sent = messages.findIndex((message: { role: string }) => message.role === "user");
    expect(sent).toBeGreaterThanOrEqual(0);
    expect(messages.slice(sent + 1).some((message: { role: string; kind: string; text?: string }) =>
      message.role === "bot" && message.kind === "text" && Boolean(message.text))).toBe(true);
  } finally { await fixture.close(); }
}, 45_000);
