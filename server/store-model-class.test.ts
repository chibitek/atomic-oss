import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store, toWireTask, type BotRecord } from "./store.ts";
import { threadEngineMode } from "../shared/engine-tiers.ts";
const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

describe("Store model class choice", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
  });
  const other = (): ModelSelection => ({ instanceId: "codex", model: "gpt-6-astra" });

  it("a new bot follows the class ladder", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas" });
    const task = store.taskByThread(bot.id, bot.threadId)!;
    expect(bot.enginePin).toBeUndefined();
    expect(task.modelAuto).toBe(true);
    expect(threadEngineMode(bot, task).kind).toBe("tier");
  });

  it("hands back the threads it names, and leaves the ones it is told to keep", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas" });
    const picked = bot.threadId;
    store.switchTaskModel(bot.id, picked, other(), false, false);
    const kept = store.createTask(bot.id)!.threadId;
    store.switchTaskModel(bot.id, kept, other(), false, false);
    store.setEngineTier(bot.id, { enginePin: false, modelClass: null, followThreads: [picked], keepThreads: [kept] });
    expect(store.taskByThread(bot.id, picked)).toMatchObject({ modelAuto: true });
    expect(store.taskByThread(bot.id, picked)!.modelPicked).toBeUndefined();
    expect(store.taskByThread(bot.id, kept)).toMatchObject({ modelPicked: true, modelSelection: other() });
    expect(new Store(selection).taskByThread(bot.id, picked)!.modelPicked).toBeUndefined();
  });

  it("puts a bot on a class without a pin, and pinning or Automatic clears the class", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas", enginePin: true });
    store.setEngineTier(bot.id, { modelClass: "Plata", followThread: bot.threadId });
    expect(store.bot(bot.id)).toMatchObject({ modelClass: "Plata" });
    expect(store.bot(bot.id)!.enginePin).toBeUndefined();
    expect(store.taskByThread(bot.id, bot.threadId)!.modelAuto).toBe(true);
    expect(new Store(selection).bot(bot.id)).toMatchObject({ modelClass: "Plata" });

    store.setEngineTier(bot.id, { enginePin: true });
    expect(store.bot(bot.id)).toMatchObject({ enginePin: true });
    expect(store.bot(bot.id)!.modelClass).toBeUndefined();

    store.setEngineTier(bot.id, { modelClass: "Añejo" });
    store.setEngineTier(bot.id, { modelClass: null });
    expect(store.bot(bot.id)!.modelClass).toBeUndefined();
    expect(store.bot(bot.id)!.enginePin).toBeUndefined();

    store.setEngineTier(bot.id, { modelClass: "Reposado" });
    store.setEngineTier(bot.id, { enginePin: false });
    expect(store.bot(bot.id)!.modelClass).toBeUndefined();
    // A tier change alone keeps the class.
    store.setEngineTier(bot.id, { modelClass: "Reposado" });
    store.setEngineTier(bot.id, { tier: "writing" });
    expect(store.bot(bot.id)).toMatchObject({ tier: "writing", modelClass: "Reposado" });
  });

  it("drops the class when a person picks the bot's default model or patches a pin", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas" });
    store.setEngineTier(bot.id, { modelClass: "Plata" });
    store.switchTaskModel(bot.id, bot.threadId, other(), false, false);
    expect(store.bot(bot.id)).toMatchObject({ modelClass: "Plata" });
    store.switchTaskModel(bot.id, bot.threadId, other(), true, false);
    expect(store.bot(bot.id)).toMatchObject({ enginePin: true, modelSelection: other() });
    expect(store.bot(bot.id)!.modelClass).toBeUndefined();
    expect(new Store(selection).bot(bot.id)!.modelClass).toBeUndefined();

    store.setEngineTier(bot.id, { modelClass: "Plata" });
    store.patchBot(bot.id, { enginePin: true });
    expect(store.bot(bot.id)!.modelClass).toBeUndefined();
  });

  it("gives one thread its own class, kept private, until a person picks that thread's model", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas", enginePin: true });
    const task = store.setThreadEngineClass(bot.id, bot.threadId, "Reposado", other())!;
    expect(task).toMatchObject({ modelAuto: true, engineClass: "Reposado", modelSelection: other() });
    expect(store.bot(bot.id)).toMatchObject({ enginePin: true });
    expect(toWireTask(task)).not.toHaveProperty("engineClass");
    expect(new Store(selection).taskByThread(bot.id, bot.threadId)).toMatchObject({ engineClass: "Reposado" });

    store.switchTaskModel(bot.id, bot.threadId, selection(), false, false);
    const chosen = store.taskByThread(bot.id, bot.threadId)!;
    expect(chosen.engineClass).toBeUndefined();
    expect(chosen.modelAuto).toBeUndefined();

    store.setThreadEngineClass(bot.id, bot.threadId, "tier");
    store.setEngineTier(bot.id, { modelClass: "Plata", followThread: bot.threadId });
    expect(store.taskByThread(bot.id, bot.threadId)!.engineClass).toBeUndefined();
  });

  it("moves every thread but the hand-picked ones onto a class set for the bot, a busy one from its next turn", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas", enginePin: true });
    const picked = store.createTask(bot.id, "Picked", false)!.threadId;
    const frozen = store.createTask(bot.id, "Frozen", false)!.threadId;
    const running = store.createTask(bot.id, "Running", false)!.threadId;
    // Only this thread: picked by hand. As the bot's default: the other
    // threads keep their model, but nobody picked it for them.
    store.switchTaskModel(bot.id, picked, other(), false, false);
    store.switchTaskModel(bot.id, bot.threadId, other(), true, false);
    expect(store.taskByThread(bot.id, frozen)!.modelSelection).toEqual(selection());
    expect(toWireTask(store.taskByThread(bot.id, picked)!)).not.toHaveProperty("modelPicked");

    store.setEngineTier(bot.id, { modelClass: "Plata" }, (threadId) => threadId === running);
    const mode = (threadId: string) => threadEngineMode(store.bot(bot.id)!, store.taskByThread(bot.id, threadId)!);
    for (const threadId of [bot.threadId, frozen, running]) expect(mode(threadId)).toEqual({ kind: "class", modelClass: "Plata" });
    expect(mode(picked)).toEqual({ kind: "pinned" });
    expect(new Store(selection).taskByThread(bot.id, picked)).toMatchObject({ modelPicked: true, modelSelection: other() });

    // A class for the thread, or Reset to default from it, hands it back.
    store.setThreadEngineClass(bot.id, picked, "Reposado");
    expect(store.taskByThread(bot.id, picked)!.modelPicked).toBeUndefined();
    store.switchTaskModel(bot.id, picked, other(), false, false);
    store.setEngineTier(bot.id, { modelClass: null, followThread: picked });
    expect(mode(picked)).toEqual({ kind: "tier" });
    expect(store.taskByThread(bot.id, picked)!.modelPicked).toBeUndefined();
  });

  it("takes a saved thread off the bot's default, and not Atomic's to choose, as picked by hand, once", () => {
    const store = new Store(selection);
    const bot = store.createBot({ name: "Atlas", enginePin: true });
    const differs = store.createTask(bot.id, "Differs", false)!.threadId;
    const auto = store.createTask(bot.id, "Auto", false)!.threadId;
    const file = join(DATA_DIR, "bots.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as BotRecord[];
    for (const record of saved.filter((entry) => entry.id === bot.id)) {
      delete record.modelPicksMarked;
      for (const task of record.tasks ?? []) {
        delete task.modelPicked;
        if (task.threadId === differs) task.modelSelection = other();
        if (task.threadId === auto) Object.assign(task, { modelSelection: other(), modelAuto: true });
      }
    }
    writeFileSync(file, JSON.stringify(saved));
    const migrated = new Store(selection);
    expect(migrated.taskByThread(bot.id, differs)!.modelPicked).toBe(true);
    expect(migrated.taskByThread(bot.id, auto)!.modelPicked).toBeUndefined();
    expect(migrated.taskByThread(bot.id, bot.threadId)!.modelPicked).toBeUndefined();

    // Once: a thread a default change leaves behind later is not a pick.
    migrated.switchTaskModel(bot.id, differs, selection(), false, false);
    migrated.switchTaskModel(bot.id, differs, other(), true, false);
    const again = new Store(selection);
    expect(again.taskByThread(bot.id, bot.threadId)!.modelPicked).toBeUndefined();
    expect(again.taskByThread(bot.id, differs)!.modelPicked).toBeUndefined();
  });

  it("reads a record with both a pin and a class as pinned, and drops an unknown class", () => {
    const store = new Store(selection);
    const pinned = store.createBot({ name: "Pinned" });
    const unknown = store.createBot({ name: "Unknown" });
    const file = join(DATA_DIR, "bots.json");
    const saved = JSON.parse(readFileSync(file, "utf8")) as BotRecord[];
    for (const bot of saved) {
      if (bot.id === pinned.id) Object.assign(bot, { enginePin: true, modelClass: "Plata" });
      if (bot.id === unknown.id) {
        Object.assign(bot, { modelClass: "L9" });
        bot.tasks![0].engineClass = "Mezcal";
        delete bot.tasks![0].modelAuto;
      }
    }
    writeFileSync(file, JSON.stringify(saved));
    const restored = new Store(selection);
    expect(restored.bot(pinned.id)).toMatchObject({ enginePin: true });
    expect(restored.bot(pinned.id)!.modelClass).toBeUndefined();
    expect(restored.bot(unknown.id)!.modelClass).toBeUndefined();
    expect(restored.taskByThread(unknown.id, unknown.threadId)!.engineClass).toBeUndefined();
  });
});
