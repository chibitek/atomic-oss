import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";

import type { Store } from "../store.ts";
import { createMessageFileRoutes } from "./message-file.ts";

function post(body: unknown) {
  const sent: Array<{ status: number; body: unknown }> = [];
  const store = {
    botByThread: () => ({ id: "bot" }),
    groupByThread: () => undefined,
    messagesFor: () => [{ id: "m1", role: "bot", kind: "text", text: "see [notes](notes.md)" }],
  } as unknown as Store;
  const handler = createMessageFileRoutes({ store, attachments: "/nonexistent", workspaceDir: () => "/nonexistent", access: () => ({}) });
  const run = handler({
    req: { headers: { "content-type": "application/json" } } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL("http://localhost/api/threads/t1/messages/m1/file"),
    path: "/api/threads/t1/messages/m1/file",
    method: "POST",
    auth: { kind: "loopback" } as never,
    json: (_res, status, payload) => { sent.push({ status, body: payload }); },
    readBody: async () => body,
  });
  return run.then(() => sent);
}

describe("POST /api/threads/:id/messages/:id/file", () => {
  it.each([null, [], "notes.md", 7, {}, { path: 5 }])("answers 400 when the body %j names no path", async (body) => {
    expect(await post(body)).toEqual([{ status: 400, body: { error: "path is required" } }]);
  });
});
