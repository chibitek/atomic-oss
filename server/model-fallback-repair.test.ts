import { describe, expect, it } from "vitest";

import type { ModelSelection } from "../shared/wire.ts";
import { repairRefusedModel } from "./model-fallback-repair.ts";

type Bot = { id: string; modelSelection: ModelSelection; tasks: Array<{ threadId: string; modelSelection?: ModelSelection }> };

function fakeStore(bot: Bot) {
  return {
    bot: (id: string) => (id === bot.id ? bot : undefined),
    taskByThread: (_botId: string, threadId: string) => bot.tasks.find((task) => task.threadId === threadId),
    patchTask: (_botId: string, threadId: string, patch: { modelSelection?: ModelSelection }) => {
      const task = bot.tasks.find((candidate) => candidate.threadId === threadId)!;
      Object.assign(task, patch);
      return task;
    },
    patchBot: (_id: string, patch: { modelSelection?: ModelSelection }) => Object.assign(bot, patch),
  } as unknown as Parameters<typeof repairRefusedModel>[0];
}

const refused = { instanceId: "atomic-engine", requested: "ollama::qwen3:8b", model: "atomic/auto" };

describe("a model the engine refused", () => {
  it("is replaced on the thread and on the bot default that named it, so the next turn does not ask again", () => {
    const bot: Bot = {
      id: "ea",
      modelSelection: { instanceId: "atomic-engine", model: "ollama::qwen3:8b" },
      tasks: [
        { threadId: "t1", modelSelection: { instanceId: "atomic-engine", model: "ollama::qwen3:8b", effort: "high" } },
        { threadId: "t2", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } },
      ],
    };
    expect(repairRefusedModel(fakeStore(bot), "ea", "t1", refused)).toEqual({ thread: true, bot: true });
    expect(bot.tasks[0]!.modelSelection).toEqual({ instanceId: "atomic-engine", model: "atomic/auto" });
    expect(bot.modelSelection).toEqual({ instanceId: "atomic-engine", model: "atomic/auto" });
    expect(bot.tasks[1]!.modelSelection).toEqual({ instanceId: "claude", model: "claude-sonnet-5" });
  });

  it("leaves a choice alone that names another engine or model (a stand-in turn, a later pick)", () => {
    const bot: Bot = {
      id: "ea",
      modelSelection: { instanceId: "qwen", model: "ollama::qwen3:8b" },
      tasks: [{ threadId: "t1", modelSelection: { instanceId: "claude", model: "claude-sonnet-5" } }],
    };
    expect(repairRefusedModel(fakeStore(bot), "ea", "t1", refused)).toEqual({ thread: false, bot: false });
    expect(bot.modelSelection).toEqual({ instanceId: "qwen", model: "ollama::qwen3:8b" });
    expect(bot.tasks[0]!.modelSelection).toEqual({ instanceId: "claude", model: "claude-sonnet-5" });
  });

  it("moves to the next model in the class when a replacement is given, dropping the refused model's effort", () => {
    const bot: Bot = {
      id: "ea",
      modelSelection: { instanceId: "hermes", model: "nous:openai/gpt-6-astra" },
      tasks: [{ threadId: "t1", modelSelection: { instanceId: "hermes", model: "nous:openai/gpt-6-astra", effort: "high" } }],
    };
    const refusedHermes = { instanceId: "hermes", requested: "nous:openai/gpt-6-astra", model: "hermes-default" };
    expect(repairRefusedModel(fakeStore(bot), "ea", "t1", refusedHermes, { instanceId: "codex", model: "gpt-6-astra" }))
      .toEqual({ thread: true, bot: true });
    expect(bot.tasks[0]!.modelSelection).toEqual({ instanceId: "codex", model: "gpt-6-astra" });
    expect(bot.modelSelection).toEqual({ instanceId: "codex", model: "gpt-6-astra" });
  });
});
