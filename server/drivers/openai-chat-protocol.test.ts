import { describe, expect, it } from "vitest";

import { ChatToolCalls } from "./openai-chat-protocol.ts";

const completeCall = { id: "call_one", type: "function" as const, function: { name: "read_notes", arguments: "{}" } };

describe("provider extra content on tool calls", () => {
  it("keeps each call's thought signature", () => {
    const calls = new ChatToolCalls();
    const extra_content = { google: { thought_signature: "c2ln" } };
    calls.add([{ ...completeCall, extra_content }, { ...completeCall, id: "call_two" }], false);
    expect(calls.finish("stop", false)).toEqual([{ ...completeCall, extra_content }, { ...completeCall, id: "call_two" }]);
  });

  it("ignores extra content that is not an object", () => {
    const calls = new ChatToolCalls();
    calls.add([{ ...completeCall, extra_content: "sig" }], false);
    expect(calls.finish("stop", false)).toEqual([completeCall]);
  });
});
