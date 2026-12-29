import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";

import permissionsModule from "./permissions-trusted.cjs";

const { permissionsDialog, requestFromServer, setPermissions, displayLine } = permissionsModule;
const REQUEST_ID = "123e4567-e89b-42d3-a456-426614174000";
const SETTINGS = { version: 1, localExecution: "always", rules: [{ id: "a1", decision: "allow", description: "Allow reading files", action: "read", match: "", app: "", enabled: true }] };

function fakeProcess(reply) {
  const proc = new EventEmitter();
  proc.messages = [];
  proc.postMessage = (message) => {
    proc.messages.push(message);
    if (reply) queueMicrotask(() => proc.emit("message", reply(message)));
  };
  return proc;
}

test("the dialog names every Allow rule and This computer, defaulting to Cancel", () => {
  const dialog = permissionsDialog(SETTINGS);
  assert.equal(dialog.defaultId, 1);
  assert.equal(dialog.cancelId, 1);
  assert.match(dialog.detail, /"Allow reading files"/);
  assert.match(dialog.detail, /Always allow/);
  assert.equal(displayLine('a\n"b"\u2028c'), "a b c");
});

test("a confirmed change is posted and resolves with what the server saved", async () => {
  const proc = fakeProcess((message) => ({ type: "permissions-set-result", requestId: message.requestId, ok: true, settings: message.settings }));
  const saved = await setPermissions({ settings: SETTINGS, packaged: true, proc: () => proc, showMessageBox: async () => ({ response: 0 }), randomId: () => REQUEST_ID });
  assert.deepEqual(saved, SETTINGS);
  assert.deepEqual(proc.messages, [{ type: "permissions-set", requestId: REQUEST_ID, settings: SETTINGS }]);
  assert.equal(proc.listenerCount("message"), 0);
});

test("Cancel sends nothing and carries the quiet cancel marker", async () => {
  const proc = fakeProcess(null);
  await assert.rejects(
    setPermissions({ settings: SETTINGS, packaged: true, proc: () => proc, showMessageBox: async () => ({ response: 1 }) }),
    /\[elevation-cancelled\]/,
  );
  assert.equal(proc.messages.length, 0);
});

test("never runs outside the packaged app or with a malformed document", async () => {
  await assert.rejects(setPermissions({ settings: SETTINGS, packaged: false, proc: () => null, showMessageBox: async () => ({ response: 0 }) }), /installed Atomic desktop app/);
  await assert.rejects(setPermissions({ settings: [], packaged: true, proc: () => null, showMessageBox: async () => ({ response: 0 }) }), /invalid permissions/);
});

test("server refusals, other requests' replies, exits and timeouts are handled", async () => {
  const refusing = fakeProcess((message) => ({ type: "permissions-set-result", requestId: message.requestId, ok: false, error: "choose a valid option" }));
  await assert.rejects(requestFromServer(refusing, SETTINGS, { randomId: () => REQUEST_ID }), /choose a valid option/);

  const silent = fakeProcess((message) => ({ type: "permissions-set-result", requestId: "123e4567-e89b-42d3-a456-426614174999", ok: true, settings: message.settings }));
  await assert.rejects(requestFromServer(silent, SETTINGS, { randomId: () => REQUEST_ID, timeoutMs: 30 }), /did not answer/);
  assert.equal(silent.listenerCount("message"), 0);

  const dying = fakeProcess(null);
  const pending = requestFromServer(dying, SETTINGS, { randomId: () => REQUEST_ID });
  dying.emit("exit", 1);
  await assert.rejects(pending, /stopped before saving/);

  await assert.rejects(requestFromServer(null, SETTINGS), /unavailable/);
  await assert.rejects(requestFromServer(fakeProcess(null), SETTINGS, { randomId: () => "not-a-uuid" }), /request id/);
});
