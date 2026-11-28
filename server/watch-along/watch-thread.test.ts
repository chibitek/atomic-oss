import { rmSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";

import { watchVideoRef } from "../../shared/watch-along.ts";
import { DATA_DIR } from "../config.ts";
import type { ModelSelection } from "../contracts.ts";
import { Store, toWireTask, type TaskPatch } from "../store.ts";

const selection = (): ModelSelection => ({ instanceId: "claude", model: "default" });

describe("watchVideoRef", () => {
  it("accepts a video id with a whole-second start and refuses anything else", () => {
    expect(watchVideoRef({ videoId: "dQw4w9WgXcQ", startS: 90 })).toEqual({ videoId: "dQw4w9WgXcQ", startS: 90 });
    for (const bad of [null, [], "dQw4w9WgXcQ", { videoId: "short", startS: 0 }, { videoId: "dQw4w9WgXcQ", startS: -1 }, { videoId: "dQw4w9WgXcQ", startS: 1.5 }, { videoId: "dQw4w9WgXcQ", startS: 86_401 }, { videoId: "dQw4w9WgXcQ" }]) {
      expect(watchVideoRef(bad)).toBeNull();
    }
  });

  it("drops extra fields", () => {
    expect(watchVideoRef({ videoId: "dQw4w9WgXcQ", startS: 0, title: "x" })).toEqual({ videoId: "dQw4w9WgXcQ", startS: 0 });
  });
});

describe("watch thread kind", () => {
  // The shared Vitest setup gives this file its own disposable home.
  beforeEach(() => rmSync(DATA_DIR, { recursive: true, force: true }));

  it("marks a thread as a watch session, survives a restart and reaches the wire", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const task = store.createTask(bot.id, "Watch-Along", false)!;
    expect(store.setTaskWatch(bot.id, task.threadId, { videoId: "dQw4w9WgXcQ", startS: 42 })).toMatchObject({ kind: "watch", watch: { videoId: "dQw4w9WgXcQ", startS: 42 } });
    const restarted = new Store(selection);
    const saved = restarted.taskByThread(bot.id, task.threadId)!;
    expect(toWireTask(saved)).toMatchObject({ kind: "watch", watch: { videoId: "dQw4w9WgXcQ", startS: 42 } });
  });

  it("refuses a bad video ref and leaves the thread a plain chat", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const task = store.createTask(bot.id, "Chat", false)!;
    expect(store.setTaskWatch(bot.id, task.threadId, { videoId: "../etc", startS: 0 })).toBeNull();
    expect(store.setTaskWatch(bot.id, "no-such-thread", { videoId: "dQw4w9WgXcQ", startS: 0 })).toBeNull();
    expect(store.taskByThread(bot.id, task.threadId)).not.toHaveProperty("kind");
  });

  it("cannot be set through a task patch", () => {
    const store = new Store(selection);
    const bot = store.createBot({}, { seedMessages: false });
    const task = store.createTask(bot.id, "Chat", false)!;
    store.patchTask(bot.id, task.threadId, { kind: "watch", watch: { videoId: "dQw4w9WgXcQ", startS: 0 } } as unknown as TaskPatch);
    expect(store.taskByThread(bot.id, task.threadId)).not.toHaveProperty("kind");
    expect(store.taskByThread(bot.id, task.threadId)).not.toHaveProperty("watch");
  });
});
