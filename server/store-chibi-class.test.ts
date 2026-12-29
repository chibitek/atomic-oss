// Chibi's default class on the store (Erick, 2026-12-15, server/chibi-defaults.ts):
// a new Chibi is made in the class it is given, and setEngineTier hands every
// named thread back to the bot's class.
import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { DATA_DIR } from "./config.ts";
import type { ModelSelection } from "./contracts.ts";
import { Store } from "./store.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "claude-sonnet-5" });

describe("Chibi's default class in the store", () => {
  beforeEach(() => {
    rmSync(DATA_DIR, { recursive: true, force: true });
  });
  it("ensureBuiltinChibi makes Chibi in the class it is given", () => {
    const store = new Store(selection);
    const engine = { instanceId: "atomic-engine", model: "atomic/auto" };
    const { chibi } = store.ensureBuiltinChibi(engine, "Plata");
    expect(store.bot(chibi.id)).toMatchObject({ modelClass: "Plata", tier: "orchestrator", modelSelection: engine });
    expect(store.bot(chibi.id)?.enginePin).toBeUndefined();
    expect(new Store(selection).bot(chibi.id)?.modelClass).toBe("Plata");
  });

  it("ensureBuiltinChibi leaves Chibi on Automatic when no class is given (a hosted workspace)", () => {
    const store = new Store(selection);
    expect(store.ensureBuiltinChibi(selection()).chibi.modelClass).toBeUndefined();
  });

  it("setEngineTier hands every named thread back to the bot's class", () => {
    const store = new Store(selection);
    const bot = store.createBot();
    const second = store.createTask(bot.id, "Second")!;
    store.setThreadEngineClass(bot.id, bot.threadId, "tier");
    store.setThreadEngineClass(bot.id, second.threadId, "Mezcal");
    store.setEngineTier(bot.id, { modelClass: "Plata", followThreads: [bot.threadId, second.threadId] });
    for (const task of store.bot(bot.id)!.tasks!) {
      expect(task.engineClass).toBeUndefined();
      expect(task.modelAuto).toBe(true);
    }
    expect(store.bot(bot.id)?.modelClass).toBe("Plata");
  });
});
