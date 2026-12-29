import { expect, it } from "vitest";
import { visibleMessages, type Bot } from "@/state/store";
import { isRetiredFailure } from "./retired-failure";

const line = (name: string, kind = "activity") => ({ kind, tool: { name, ok: false } });
const OLD = "One or more tool operations failed or were denied. See the tool results; the final response is not an execution receipt.";

it("recognizes the old line in both wordings, and the incident note that quotes it", () => {
  expect(isRetiredFailure(line(`error: ${OLD}`))).toBe(true);
  expect(isRetiredFailure(line("error: One or more tool operations were denied. See the tool results"))).toBe(true);
  expect(isRetiredFailure(line(`Incident: Scout's run in its thread #Plan failed: "${OLD}"`))).toBe(true);
});

it("keeps every other failure, and a message that only talks about the line", () => {
  expect(isRetiredFailure(line("error: You have hit your session limit"))).toBe(false);
  expect(isRetiredFailure(line('Incident: Scout\'s run failed: "Internal error"'))).toBe(false);
  expect(isRetiredFailure(line(`error: ${OLD}`, "text"))).toBe(false);
  expect(isRetiredFailure({ kind: "text" })).toBe(false);
});

it("leaves the line out of a chat without losing what came before it", () => {
  const messages = [
    { id: "ask", role: "user", kind: "text", text: "Hi" },
    { id: "answer", parentId: "ask", role: "bot", kind: "text", text: "Done" },
    { id: "old", parentId: "answer", role: "bot", ...line(`error: ${OLD}`) },
    { id: "next", parentId: "old", role: "user", kind: "text", text: "Thanks" },
  ];
  for (const activeLeafId of ["next", "old", undefined]) {
    const shown = visibleMessages({ messages, activeLeafId } as unknown as Bot).map((message) => message.id);
    expect(shown).toEqual(activeLeafId === "old" ? ["ask", "answer"] : ["ask", "answer", "next"]);
  }
});
