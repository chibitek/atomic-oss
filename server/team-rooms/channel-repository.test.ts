import { expect, it, vi } from "vitest";
import { checkChannelRepository, verifyChannelRepository } from "../../supabase/atomic-rooms/functions/rooms-api/channel-repository.ts";

const result = { user_id: "owner", repository: "Chibitek/Atomic", permissions: { pull: true, push: true } };
const reply = (value = result) => ({ jsonrpc: "2.0", id: "channel-repository", result: { content: [{ type: "text", text: JSON.stringify(value) }], isError: false } });
it("uses the fixed Nexus destination and caller token; accepts JSON and SSE without caching", async () => {
  const fetcher = vi.fn(async () => Response.json(reply()));
  await verifyChannelRepository("personal-token", "owner", "chibitek/atomic", fetcher);
  await verifyChannelRepository("personal-token", "owner", "chibitek/atomic", fetcher);
  expect(fetcher).toHaveBeenCalledTimes(2);
  const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe("https://api.nexus.example.invalid/mcp");
  expect(init.redirect).toBe("error");
  expect(init.headers).toMatchObject({ authorization: "Bearer personal-token" });
  expect(JSON.parse(String(init.body)).params).toEqual({ name: "github_repo_permission", arguments: { owner: "chibitek", repo: "atomic" } });
  await verifyChannelRepository("personal-token", "owner", "chibitek/atomic", async () =>
    new Response(`event: message\r\ndata: ${JSON.stringify(reply())}\r\n\r\n`, { headers: { "content-type": "text/event-stream" } }));
});
it("refuses wrong owners, wrong repositories, read-only grants and tool errors", async () => {
  for (const value of [ { ...result, user_id: "another-person" }, { ...result, repository: "chibitek/stiki" },
    { ...result, permissions: { pull: true, push: false } }, { ...result, permissions: { pull: false, push: true } } ]) {
    await expect(verifyChannelRepository("token", "owner", "chibitek/atomic", async () => Response.json(reply(value)))).rejects.toThrow();
  }
  for (const response of [Response.json({ ...reply(), error: { code: -1 } }), Response.json({ ...reply(), id: "other" }),
    new Response("unavailable", { status: 503 }), new Response("x".repeat(32_769)), Response.json({})]) {
    await expect(verifyChannelRepository("token", "owner", "chibitek/atomic", async () => response)).rejects.toThrow();
  }
});
it("rejects malformed repositories and absent credentials before network access", async () => {
  const fetcher = vi.fn();
  for (const repository of ["https://github.com/chibitek/atomic", "chibitek/..", "../atomic", "chibitek/a/b", "chibitek/atomic?token=x"]) {
    await expect(verifyChannelRepository("token", "owner", repository, fetcher)).rejects.toThrow();
  }
  await expect(verifyChannelRepository("", "owner", "chibitek/atomic", fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it("checks membership, Channel kind and owner identity before contacting Nexus", async () => {
  const body = { room_id: "11111111-1111-4111-8111-111111111111", stiki_token: "token", repository: "chibitek/atomic" };
  const deps = { membership: vi.fn(async () => undefined), room: async () => ({ source: { kind: "channel" } }), verifyStiki: async () => ({ sub: "owner" }) };
  const fetcher = vi.fn(async () => Response.json(reply()));
  await expect(checkChannelRepository("owner", body, deps, fetcher)).resolves.toEqual({ allowed: true });
  expect(deps.membership).toHaveBeenCalledWith(body.room_id, "owner");
  fetcher.mockClear();
  for (const denied of [
    { ...deps, membership: async () => { throw new Error("removed"); } },
    { ...deps, room: async () => ({ source: null }) },
    { ...deps, verifyStiki: async () => ({ sub: "someone-else" }) },
  ]) await expect(checkChannelRepository("owner", body, denied, fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});
