// Watch-Along needs Chibitek sign-in, which the open-source edition does not include.
import { expect, it } from "vitest";
import { launchVerificationServer } from "../../scripts/control-omb.ts";

async function api(method: string, path: string, body?: unknown, server?: Awaited<ReturnType<typeof launchVerificationServer>>) {
  if (!server) throw new Error("server required");
  const response = await fetch(server.info.url + path, {
    method,
    headers: { "content-type": "application/json", origin: server.info.url },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() as any };
}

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

