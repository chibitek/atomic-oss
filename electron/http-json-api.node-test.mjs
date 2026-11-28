import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer } from "node:net";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createJsonApi } = require("./http-json-api.cjs");

test("a request that resolves normally returns the parsed body", async () => {
  const fetchImpl = async () => ({ status: 200, json: async () => ({ ok: true }) });
  const api = createJsonApi("http://127.0.0.1:1", { fetchImpl });
  const result = await api("/api/health");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
});

test("a connection accepted but never answered rejects within the timeout instead of hanging forever", async () => {
  // Mirrors the Mac CI hang: the socket accepts, then never writes a byte.
  const sockets = new Set();
  const server = createServer((socket) => {
    socket.on("error", () => {});
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const api = createJsonApi(`http://127.0.0.1:${port}`, { timeoutMs: 200 });
  const startedAt = Date.now();
  await assert.rejects(() => api("/api/health"));
  assert.ok(Date.now() - startedAt < 5_000, "must bail out well before an unbounded wait");
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => server.close(resolve));
});
