import assert from "node:assert/strict";
import { test } from "node:test";

import godModeModule from "./god-mode-trusted.cjs";

const { createTrustedGodModeCoordinator, godModeRequest } = godModeModule;
const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
const REQUEST_ID_2 = "123e4567-e89b-42d3-a456-426614174001";

function idSequence(...ids) {
  let index = 0;
  return () => ids[index++] ?? (() => { throw new Error("test request id sequence exhausted"); })();
}

function fakeProcess() {
  const messages = [];
  return { messages, postMessage: (message) => messages.push(message) };
}

test("turning GOD MODE on resolves only after the server commits it", async () => {
  const proc = fakeProcess();
  const coordinator = createTrustedGodModeCoordinator({ randomId: () => REQUEST_ID });
  let settled = false;
  const pending = coordinator.request(proc, true).then((result) => { settled = true; return result; });
  assert.deepEqual(proc.messages[0], { type: "god-mode-set", requestId: REQUEST_ID, enabled: true });
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID, ok: true, godMode: false });
  assert.deepEqual(proc.messages[1], { type: "god-mode-confirm", requestId: REQUEST_ID });
  coordinator.receive(proc, { type: "god-mode-confirm-result", requestId: REQUEST_ID, ok: true });
  assert.deepEqual(proc.messages[2], { type: "god-mode-finalize", requestId: REQUEST_ID });
  coordinator.receive(proc, { type: "god-mode-finalize-result", requestId: REQUEST_ID, ok: true });
  assert.deepEqual(proc.messages[3], { type: "god-mode-commit", requestId: REQUEST_ID });
  await Promise.resolve();
  assert.equal(settled, false);
  coordinator.receive(proc, { type: "god-mode-commit-result", requestId: REQUEST_ID, ok: true, godMode: true });
  assert.deepEqual(await pending, { godMode: true });
});

test("a result from another process or phase never advances the grant", async () => {
  const proc = fakeProcess();
  const other = fakeProcess();
  const coordinator = createTrustedGodModeCoordinator({ randomId: () => REQUEST_ID });
  const pending = coordinator.request(proc, true);
  assert.equal(coordinator.receive(other, { type: "god-mode-result", requestId: REQUEST_ID, ok: true, godMode: false }), true);
  assert.equal(coordinator.receive(proc, { type: "god-mode-commit-result", requestId: REQUEST_ID, ok: true, godMode: true }), true);
  assert.equal(proc.messages.length, 1);
  coordinator.rejectProcess(proc);
  await assert.rejects(pending, /stopped/);
});

test("an uncommitted turn-on is revoked on the same port before failing", async () => {
  const proc = fakeProcess();
  const coordinator = createTrustedGodModeCoordinator({ randomId: idSequence(REQUEST_ID, REQUEST_ID_2) });
  const pending = coordinator.request(proc, true);
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID, ok: true, godMode: false });
  coordinator.receive(proc, { type: "god-mode-confirm-result", requestId: REQUEST_ID, ok: true });
  coordinator.receive(proc, { type: "god-mode-finalize-result", requestId: REQUEST_ID, ok: true });
  coordinator.receive(proc, { type: "god-mode-commit-result", requestId: REQUEST_ID, ok: true, godMode: false });
  assert.deepEqual(proc.messages.at(-1), { type: "god-mode-set", requestId: REQUEST_ID_2, enabled: false });
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID_2, ok: true, godMode: false });
  await assert.rejects(pending, /not committed/);
});

test("a timed-out turn-on is revoked", async () => {
  const proc = fakeProcess();
  const coordinator = createTrustedGodModeCoordinator({ randomId: idSequence(REQUEST_ID, REQUEST_ID_2), timeoutMs: 50 });
  const pending = coordinator.request(proc, true);
  while (proc.messages.length < 2) await new Promise((resolve) => setTimeout(resolve, 2));
  assert.deepEqual(proc.messages.at(-1), { type: "god-mode-set", requestId: REQUEST_ID_2, enabled: false });
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID_2, ok: true, godMode: false });
  await assert.rejects(pending, /did not answer/);
});

test("turning GOD MODE off is one message and a refusal is reported", async () => {
  const proc = fakeProcess();
  const coordinator = createTrustedGodModeCoordinator({ randomId: idSequence(REQUEST_ID, REQUEST_ID_2) });
  const off = coordinator.request(proc, false);
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID, ok: true, godMode: false });
  assert.deepEqual(await off, { godMode: false });
  const on = coordinator.request(proc, true);
  coordinator.receive(proc, { type: "god-mode-result", requestId: REQUEST_ID_2, ok: false, error: "GOD MODE is not available on a shared workspace" });
  await assert.rejects(on, /shared workspace/);
  assert.equal(proc.messages.length, 2);
});

test("requests are validated", () => {
  assert.throws(() => godModeRequest("not-a-uuid", true), /request id/);
  assert.throws(() => godModeRequest(REQUEST_ID, "yes"), /selection/);
});
