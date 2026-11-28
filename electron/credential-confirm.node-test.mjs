import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { CREDENTIAL_LABELS, ELEVATION_CANCELLED_MARKER, createCredentialConfirm } from "./elevation-confirm.mjs";

const CONFIRM = { response: 0 };
const CANCEL = { response: 1 };

function harness(answers) {
  const dialogs = [];
  let writes = 0;
  const confirm = createCredentialConfirm({
    showMessageBox: async (options) => {
      dialogs.push(options);
      return answers.shift() ?? CANCEL;
    },
  });
  const proceed = async () => { writes += 1; return { ok: true }; };
  return { confirm, dialogs, proceed, writes: () => writes };
}

test("saving a workspace key asks first and writes only on confirm", async () => {
  const h = harness([CONFIRM]);
  assert.deepEqual(await h.confirm.workspaceCredential("anthropicApiKey", "sk-new", h.proceed), { ok: true });
  assert.equal(h.writes(), 1);
  assert.equal(h.dialogs.length, 1);
  assert.match(h.dialogs[0].message, /Save this Anthropic API key\?/);
  assert.equal(h.dialogs[0].defaultId, 1);
  assert.equal(h.dialogs[0].cancelId, 1);
});

test("Cancel writes nothing and rejects with the quiet marker", async () => {
  const h = harness([CANCEL]);
  await assert.rejects(h.confirm.workspaceCredential("mistralApiKey", "k", h.proceed), (error) => error.message.includes(ELEVATION_CANCELLED_MARKER));
  assert.equal(h.writes(), 0);
});

test("clearing a key is its own question", async () => {
  const h = harness([CONFIRM]);
  await h.confirm.workspaceCredential("xaiApiKey", "   ", h.proceed);
  assert.match(h.dialogs[0].message, /Remove the saved Grok \(xAI\) API key\?/);
  assert.equal(h.dialogs[0].buttons[0], "Remove key");
});

test("every write prompts: there is no reuse window for keys", async () => {
  const h = harness([CONFIRM, CANCEL]);
  await h.confirm.workspaceCredential("ttsKey", "a", h.proceed);
  await assert.rejects(h.confirm.workspaceCredential("ttsKey", "a", h.proceed));
  assert.equal(h.dialogs.length, 2);
  assert.equal(h.writes(), 1);
});

test("a provider account's key is confirmed for save and removal", async () => {
  const h = harness([CONFIRM, CANCEL]);
  await h.confirm.instanceKey("openrouter-1", "k", h.proceed);
  assert.match(h.dialogs[0].message, /Save this key for this provider account\?/);
  await assert.rejects(h.confirm.instanceKey("openrouter-1", "", h.proceed));
  assert.match(h.dialogs[1].message, /Remove the saved key for this provider account\?/);
  assert.equal(h.writes(), 1);
});

test("malformed requests skip the dialog and reach the handler, which rejects them", async () => {
  const h = harness([]);
  await h.confirm.workspaceCredential("notASlot", "k", h.proceed);
  await h.confirm.workspaceCredential("anthropicApiKey", 42, h.proceed);
  await h.confirm.workspaceCredential("__proto__", "k", h.proceed);
  await h.confirm.instanceKey("../etc", "k", h.proceed);
  await h.confirm.instanceKey("ok-id", null, h.proceed);
  assert.equal(h.dialogs.length, 0);
  assert.equal(h.writes(), 5);
});

test("every credential slot main.mjs accepts has a label", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  const block = main.slice(main.indexOf("const CREDENTIAL_PATCH = {"), main.indexOf("};", main.indexOf("const CREDENTIAL_PATCH = {")));
  const slots = [...block.matchAll(/^\s+([A-Za-z]+): \(value\)/gm)].map((match) => match[1]);
  assert.ok(slots.length >= 10);
  assert.deepEqual(slots.filter((slot) => !Object.hasOwn(CREDENTIAL_LABELS, slot)), []);
});

test("both credential handlers in main.mjs go through the confirmation", () => {
  const main = readFileSync(new URL("./main.mjs", import.meta.url), "utf8");
  assert.match(main, /ipcMain\.handle\("credential:set"[^\n]*\n\s+credentialConfirm\.workspaceCredential\(/);
  assert.match(main, /ipcMain\.handle\("instance-key:set"[^\n]*\n\s+credentialConfirm\.instanceKey\(/);
});
