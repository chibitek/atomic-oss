// Pure pieces of the connected-assistant tools (scripts/assistant-tools.ts).
import { describe, expect, it } from "vitest";

import { assistantTools, atomicEngineBot, createAssistantHandler, decodeImages, IMAGE_MAX_BYTES, IMAGE_MAX_COUNT, latestReply, replyImagesOf } from "../scripts/assistant-tools.ts";

describe("the reply an assistant reports", () => {
  it("is the bot's text since the request, never the turn's digest, cards or tool lines", () => {
    expect(latestReply([
      { role: "user", kind: "text", text: "go" },
      { role: "bot", kind: "activity", text: "Ran tests", tool: { name: "bash" } },
      { role: "bot", kind: "text", text: "All green." },
      { role: "bot", kind: "digest", text: "[digest] · no tool activity observed in this turn · reply: All green." },
    ])).toBe("All green.");
    expect(latestReply([{ role: "user", text: "go" }, { role: "bot", kind: "digest", text: "[digest] · reply: x" }])).toBeNull();
  });

  it("carries the images the bot sent since the request", () => {
    expect(replyImagesOf([
      { role: "user", images: [{ id: "mine.png" }] },
      { role: "bot", kind: "text", images: [{ id: "chart.png" }] },
    ])).toEqual([{ id: "chart.png" }]);
  });
});

describe("images an assistant sends", () => {
  const png = Buffer.from("89504e47", "hex").toString("base64");

  it("decodes PNG, JPEG, GIF and WebP with a name", () => {
    expect(decodeImages([{ name: " a.png ", mime_type: "image/png", data_base64: png }, { mime_type: "IMAGE/JPEG", data_base64: `data:image/jpeg;base64,${png}` }]))
      .toEqual([{ name: "a.png", mime: "image/png", bytes: Buffer.from("89504e47", "hex") }, { name: "image-2", mime: "image/jpeg", bytes: Buffer.from("89504e47", "hex") }]);
    expect(decodeImages(undefined)).toEqual([]);
  });

  it("keeps the app composer's limits and refuses other types", () => {
    const one = { mime_type: "image/png", data_base64: png };
    expect(() => decodeImages(Array.from({ length: IMAGE_MAX_COUNT + 1 }, () => one))).toThrow(/no more than 4/);
    expect(() => decodeImages([{ mime_type: "image/svg+xml", data_base64: png }])).toThrow(/PNG, JPEG, GIF or WebP/);
    expect(() => decodeImages([{ mime_type: "image/png", data_base64: "not base64!" }])).toThrow(/not base64/);
    expect(() => decodeImages([{ mime_type: "image/png", data_base64: Buffer.alloc(IMAGE_MAX_BYTES + 1).toString("base64") }])).toThrow(/larger than 10 MB/);
    expect(() => decodeImages("x")).toThrow(/must be a list/);
  });
});

describe("handing work to Atomic Engine (Auto)", () => {
  const chibi = { id: "chibi", name: "Chibi", chiefOfStaff: true, enginePin: false, modelSelection: { instanceId: "atomic-engine", model: "atomic/auto" } };
  const pinnedClaude = { id: "dev", name: "Dev", enginePin: true, modelSelection: { instanceId: "claude-code", model: "claude-opus-5" } };
  const pinnedEngine = { id: "eng", name: "Eng", enginePin: true, modelSelection: { instanceId: "atomic-engine", model: "atomic/auto" } };

  it("is offered to Claude Code and Codex as atomic_engine", () => {
    const tool = assistantTools(false).find((candidate) => candidate.name === "atomic_engine");
    expect(tool!.description).toContain("Atomic Engine (Auto)");
    expect((tool!.inputSchema as { required: string[] }).required).toEqual(["task"]);
  });

  it("goes to Chibi by default, or a named bot on Atomic Engine", () => {
    expect(atomicEngineBot([pinnedClaude, chibi], undefined).id).toBe("chibi");
    expect(atomicEngineBot([pinnedClaude, chibi, pinnedEngine], "Eng").id).toBe("eng");
  });

  it("refuses a bot pinned to another engine instead of running there", () => {
    expect(() => atomicEngineBot([pinnedClaude, chibi], "dev")).toThrow(/pinned to claude-code, not Atomic Engine \(Auto\)/);
  });

  it("opens a thread, sends the task, waits and returns the reply", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [];
    const delegate = async (name: string, args: Record<string, unknown>) => {
      calls.push([name, args]);
      if (name === "list_bots") return { bots: [chibi] };
      if (name === "create_task") return { task: { taskId: "t-1" } };
      if (name === "wait_for_conversation") return { status: "settled", messages: [{ role: "user", kind: "text", text: "go" }, { role: "bot", kind: "text", text: "Done." }] };
      return {};
    };
    const fetcher = async () => ({ images: [] });
    const result = await createAssistantHandler(delegate)("atomic_engine", { task: "Summarise the repo" }, fetcher) as Record<string, unknown>;
    expect(result).toMatchObject({ engine: "Atomic Engine (Auto)", bot_id: "chibi", thread_id: "t-1", status: "settled", reply: "Done." });
    expect(calls.map(([name]) => name)).toEqual(["list_bots", "create_task", "send_bot_message", "list_bots", "wait_for_conversation"]);
    expect(calls[1]![1]).toMatchObject({ target_id: "chibi", title: "Atomic Engine (Auto)" });
    expect(calls[2]![1]).toMatchObject({ bot_id: "chibi", task_id: "t-1", text: "Summarise the repo" });
  });
});
