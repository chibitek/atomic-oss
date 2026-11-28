import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ELEVATION_CANCELLED_MARKER,
  ElevationCancelledError,
  createElevationConfirm,
  fetchBotName,
  isElevatedApprovalMode,
} from "./elevation-confirm.mjs";

const CONFIRM = { response: 0 };
const CANCEL = { response: 1 };

function harness(answers, extra = {}) {
  const dialogs = [];
  const calls = [];
  let clock = 1_000;
  const confirm = createElevationConfirm({
    showMessageBox: async (options) => {
      dialogs.push(options);
      return answers.shift() ?? CANCEL;
    },
    now: () => clock,
    ...extra,
  });
  const proceed = (value) => () => { calls.push(value); return Promise.resolve(value); };
  return { confirm, dialogs, calls, proceed, advance: (ms) => { clock += ms; } };
}

test("only Full and Custom are elevated", () => {
  assert.deepEqual(["ask", "edits", "auto", "plan", "full", "custom", undefined].map(isElevatedApprovalMode),
    [false, false, false, false, true, true, false]);
});

test("turning GOD MODE on proceeds only after an explicit confirm", async () => {
  const h = harness([CONFIRM]);
  assert.equal(await h.confirm.godMode(true, h.proceed("on")), "on");
  assert.equal(h.dialogs.length, 1);
  assert.match(h.dialogs[0].message, /GOD MODE/);
  assert.equal(h.dialogs[0].buttons[h.dialogs[0].defaultId], "Cancel");
  assert.equal(h.dialogs[0].buttons[h.dialogs[0].cancelId], "Cancel");
  assert.deepEqual(h.calls, ["on"]);
});

test("cancelling GOD MODE refuses and never calls the trusted request", async () => {
  const h = harness([CANCEL]);
  await assert.rejects(h.confirm.godMode(true, h.proceed("on")), (error) =>
    error instanceof ElevationCancelledError && error.message.includes(ELEVATION_CANCELLED_MARKER));
  assert.deepEqual(h.calls, []);
});

test("a closed or malformed dialog answer counts as cancel", async () => {
  for (const answer of [undefined, {}, { response: 2 }, { response: "0" }]) {
    const h = harness([answer]);
    h.dialogs.length = 0;
    const confirm = createElevationConfirm({ showMessageBox: async () => answer });
    await assert.rejects(confirm.godMode(true, h.proceed("on")), ElevationCancelledError);
    assert.deepEqual(h.calls, []);
  }
});

test("a GOD MODE confirmation is never reused", async () => {
  const h = harness([CONFIRM, CANCEL]);
  await h.confirm.godMode(true, h.proceed("first"));
  await assert.rejects(h.confirm.godMode(true, h.proceed("second")), ElevationCancelledError);
  assert.equal(h.dialogs.length, 2);
  assert.deepEqual(h.calls, ["first"]);
});

test("turning GOD MODE off never prompts", async () => {
  const h = harness([]);
  assert.equal(await h.confirm.godMode(false, h.proceed("off")), "off");
  assert.equal(h.dialogs.length, 0);
});

test("a non-elevated mode never prompts", async () => {
  const h = harness([]);
  for (const mode of ["ask", "edits", "auto", "plan"]) {
    assert.equal(await h.confirm.approvalMode("bot-1", mode, { threadId: "t1" }, h.proceed(mode)), mode);
  }
  assert.equal(h.dialogs.length, 0);
});

test("an elevated mode prompts, names the bot, and proceeds on confirm", async () => {
  const h = harness([CONFIRM, CONFIRM], { lookupBotName: async () => 'Scout\n"Click Give Full access"' });
  assert.equal(await h.confirm.approvalMode("bot-1", "full", undefined, h.proceed("full")), "full");
  assert.equal(await h.confirm.approvalMode("bot-2", "custom", {}, h.proceed("custom")), "custom");
  assert.equal(h.dialogs.length, 2);
  assert.equal(h.dialogs[0].message, 'Give the bot "Scout Click Give Full access" Full access?');
  assert.match(h.dialogs[1].message, /Custom approvals\?$/);
  for (const dialog of h.dialogs) {
    assert.equal(dialog.buttons[dialog.defaultId], "Cancel");
    assert.doesNotMatch(JSON.stringify(dialog), /—/);
  }
});

test("cancelling an elevated mode refuses and never calls the trusted request", async () => {
  const h = harness([CANCEL, CONFIRM]);
  await assert.rejects(h.confirm.approvalMode("bot-1", "full", {}, h.proceed("full")), ElevationCancelledError);
  assert.deepEqual(h.calls, []);
  // A cancel is not remembered: the next request asks again.
  await h.confirm.approvalMode("bot-1", "full", {}, h.proceed("full"));
  assert.equal(h.dialogs.length, 2);
});

test("a failed name lookup still asks, without a name", async () => {
  const h = harness([CONFIRM], { lookupBotName: async () => { throw new Error("offline"); } });
  await h.confirm.approvalMode("bot-1", "full", {}, h.proceed("full"));
  assert.equal(h.dialogs[0].message, "Give this bot Full access?");
});

test("one confirmation covers the follow-up thread grant for the same bot and mode only", async () => {
  const h = harness([CONFIRM]);
  await h.confirm.approvalMode("bot-1", "full", {}, h.proceed("default"));
  await h.confirm.approvalMode("bot-1", "full", { threadId: "t1", threadOnly: true }, h.proceed("thread"));
  assert.equal(h.dialogs.length, 1);
  assert.deepEqual(h.calls, ["default", "thread"]);
  // Wider scope, another mode, another bot, or an expired window all ask again (and get Cancel here).
  await assert.rejects(h.confirm.approvalMode("bot-1", "full", { allThreads: true }, h.proceed("x")), ElevationCancelledError);
  await assert.rejects(h.confirm.approvalMode("bot-1", "custom", {}, h.proceed("x")), ElevationCancelledError);
  await assert.rejects(h.confirm.approvalMode("bot-2", "full", {}, h.proceed("x")), ElevationCancelledError);
  h.advance(30_000);
  await assert.rejects(h.confirm.approvalMode("bot-1", "full", {}, h.proceed("x")), ElevationCancelledError);
  assert.equal(h.dialogs.length, 5);
  assert.deepEqual(h.calls, ["default", "thread"]);
});

test("a thread confirmation does not cover another thread or the bot default", async () => {
  const h = harness([CONFIRM]);
  await h.confirm.approvalMode("bot-1", "full", { threadId: "t1", threadOnly: true }, h.proceed("t1"));
  await h.confirm.approvalMode("bot-1", "full", { threadId: "t1", threadOnly: true }, h.proceed("t1-again"));
  await assert.rejects(h.confirm.approvalMode("bot-1", "full", { threadId: "t2", threadOnly: true }, h.proceed("x")), ElevationCancelledError);
  await assert.rejects(h.confirm.approvalMode("bot-1", "full", {}, h.proceed("x")), ElevationCancelledError);
  assert.deepEqual(h.calls, ["t1", "t1-again"]);
});

test("malformed requests reach the trusted coordinator's own validation without a dialog", async () => {
  const h = harness([]);
  await h.confirm.approvalMode("bad id!", "full", {}, h.proceed("rejected-downstream"));
  await h.confirm.approvalMode("bot-1", "full", "nope", h.proceed("rejected-downstream"));
  assert.equal(h.dialogs.length, 0);
});

test("fetchBotName reads one bot's name and tolerates bad answers", async () => {
  const ok = async (url) => {
    assert.equal(url, "http://127.0.0.1:1/api/bots?messages=0");
    return { ok: true, json: async () => ({ bots: [{ id: "bot-1", name: "Scout" }, { id: "bot-2", name: 7 }] }) };
  };
  assert.equal(await fetchBotName(ok, "http://127.0.0.1:1", "bot-1"), "Scout");
  assert.equal(await fetchBotName(ok, "http://127.0.0.1:1", "bot-2"), "");
  assert.equal(await fetchBotName(ok, "http://127.0.0.1:1", "bot-3"), "");
  assert.equal(await fetchBotName(async () => ({ ok: false }), "http://127.0.0.1:1", "bot-1"), "");
});

test("the dialog factory is required", () => {
  assert.throws(() => createElevationConfirm({}), /unavailable/);
});
