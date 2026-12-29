import { rmSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { dropStockAutoOnce, initialGodMode, levelPicked, openerPick, withoutStockAuto } from "./approval-picks.ts";
import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store } from "./store.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

describe("GOD MODE a workspace starts with", () => {
  it("is on in the desktop app, unless a person chose before", () => {
    expect(initialGodMode({}, true)).toBe(true);
    expect(initialGodMode({ newBotDefaults: { profile: { approvalMode: "auto" } } }, true)).toBe(true);
    expect(initialGodMode({ newBotDefaults: { profile: { approvalMode: "ask" } } }, true)).toBe(false);
    expect(initialGodMode({ godMode: false }, true)).toBeUndefined();
    expect(initialGodMode({ godMode: true }, true)).toBeUndefined();
  });

  it("is left alone on a server without the desktop app", () => {
    expect(initialGodMode({}, false)).toBeUndefined();
  });
});

describe("levels a person picked", () => {
  beforeEach(() => { rmSync(DATA_DIR, { recursive: true, force: true }); });

  it("drops the Auto the old new-bot editor saved by itself, and no real choice", () => {
    expect(withoutStockAuto({ profile: { approvalMode: "auto" as const, computer: "cloud" }, memory: { a: "b" } })).toEqual({ profile: { computer: "cloud" }, memory: { a: "b" } });
    expect(withoutStockAuto({ profile: { approvalMode: "auto" as const, computer: "local" } })).toBeUndefined();
    expect(withoutStockAuto({ profile: { approvalMode: "ask" as const } })).toBeUndefined();
    expect(withoutStockAuto(undefined)).toBeUndefined();
  });

  it("drops it once per workspace, so an Auto saved later is a choice", () => {
    const marker = join(DATA_DIR, "stock-auto-test");
    rmSync(marker, { force: true });
    const saved: unknown[] = [];
    const run = () => dropStockAutoOnce(marker, { profile: { approvalMode: "auto" as const } }, (next) => { saved.push(next); });
    run();
    run();
    rmSync(marker, { force: true });
    expect(saved).toEqual([{ profile: {} }]);
  });

  it("counts a phone's earlier choice until one is made on the computer", () => {
    expect(levelPicked({}, undefined)).toBe(false);
    expect(levelPicked({}, "ask")).toBe(true);
    expect(levelPicked({}, "full")).toBe(false);
    expect(levelPicked({ approvalPicked: false }, "ask")).toBe(false);
  });

  it("carries a held bot's level into the threads it opens, and nothing otherwise", () => {
    expect(openerPick({ approvalMode: "auto" }, undefined)).toBeUndefined();
    expect(openerPick({ approvalMode: "full", approvalPicked: false }, "ask")).toBeUndefined();
    expect(openerPick({ approvalMode: "ask", approvalPicked: true }, undefined)).toEqual({ approvalMode: "ask", approvalPicked: true, autoApprove: false, alwaysAllow: [] });
    expect(openerPick({ approvalMode: "auto", approvalPicked: true }, undefined)).toMatchObject({ approvalMode: "auto", autoApprove: true });
    // Plan and Custom need the person's own confirmation on each thread.
    expect(openerPick({ approvalMode: "custom", approvalPicked: true }, undefined)).toMatchObject({ approvalMode: "ask" });
  });

  it("keeps a bot saved on Manual, but not a thread's copy of it", () => {
    const store = new Store(selection);
    const [manual, local, auto] = [store.createBot({ name: "Manual", modelSelection: selection() }), store.createBot({ name: "Local", modelSelection: selection() }), store.createBot({ name: "Auto", modelSelection: selection() })];
    store.patchBot(manual.id, { approvalMode: "ask" });
    store.patchBot(local.id, { approvalMode: "ask", computer: "local" });
    store.patchBot(auto.id, { approvalMode: "auto" });
    const thread = store.createTask(auto.id, "Copied")!;
    store.patchTask(auto.id, thread.threadId, { approvalMode: "ask" });
    store.keepPickedApprovalModes();
    expect(store.bot(manual.id)?.approvalPicked).toBe(true);
    expect(store.bot(local.id)?.approvalPicked).toBeUndefined();
    expect(store.projectBotForTask(auto.id, thread.threadId)?.approvalPicked).toBeUndefined();
  });

  it("keeps Accept edits and Custom when GOD MODE becomes the default, and nothing else", () => {
    const store = new Store(selection);
    const [edits, auto] = [store.createBot({ name: "Edits", modelSelection: selection() }), store.createBot({ name: "Auto", modelSelection: selection() })];
    store.patchBot(edits.id, { approvalMode: "edits" });
    store.patchBot(auto.id, { approvalMode: "auto" });
    const thread = store.createTask(auto.id, "Custom one")!;
    store.patchTask(auto.id, thread.threadId, { approvalMode: "custom" });
    store.keepPickedApprovalModes();
    expect(store.bot(edits.id)?.approvalPicked).toBe(true);
    expect(store.bot(auto.id)?.approvalPicked).toBeUndefined();
    expect(store.projectBotForTask(auto.id, thread.threadId)?.approvalPicked).toBe(true);
  });

  it("follows the bot's pick in every thread without one of its own, and clears with GOD MODE for all", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Worker", modelSelection: selection() });
    const own = store.createTask(bot.id, "Own")!;
    store.patchTask(bot.id, own.threadId, { approvalPicked: false });
    store.patchBot(bot.id, { approvalMode: "ask", approvalPicked: true });
    const later = store.createTask(bot.id, "Later")!;
    expect(store.projectBotForTask(bot.id, later.threadId)).toMatchObject({ approvalMode: "ask", approvalPicked: true });
    expect(store.projectBotForTask(bot.id, own.threadId)?.approvalPicked).toBe(false);
    store.setAllThreadApprovalMode(bot.id, "full");
    expect(store.tasks(bot.id).map(task => store.projectBotForTask(bot.id, task.threadId)?.approvalPicked)).toEqual(store.tasks(bot.id).map(() => false));
  });
});
