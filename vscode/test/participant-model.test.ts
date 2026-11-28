import { describe, expect, it } from "vitest";

import type { Bot } from "../src/atomic";
import { buildChatMessage } from "../src/message";
import { lastThread, resolveTarget } from "../src/participant-model";

const bot = (patch: Partial<Bot>): Bot => ({ id: patch.name ?? "x", name: "x", chiefOfStaff: false, busy: false, tasks: [], ...patch });
const chibi = bot({ id: "b-chibi", name: "Chibi", chiefOfStaff: true });
const sales = bot({ id: "b-sales", name: "Sales" });
const salesLead = bot({ id: "b-lead", name: "Sales Lead" });
const team = [chibi, sales, salesLead];
const previous = { botId: "b-sales", botName: "Sales", threadId: "t-1" };

describe("@atomic target", () => {
  it("starts a thread with the default bot when the chat is new", () => {
    expect(resolveTarget(undefined, " fix the build ", team, "Chibi", undefined)).toEqual({ kind: "bot", bot: chibi, prompt: "fix the build", fresh: true });
  });

  it("continues the thread the chat was already in", () => {
    expect(resolveTarget(undefined, "and the tests", team, "Chibi", previous)).toEqual({ kind: "bot", bot: sales, prompt: "and the tests", fresh: false });
  });

  it("starts over with the default bot after a thread's bot was removed", () => {
    expect(resolveTarget(undefined, "hi", [chibi], "Chibi", previous)).toMatchObject({ bot: chibi, fresh: true });
  });

  it("/bot picks the longest matching name and starts a fresh thread", () => {
    expect(resolveTarget("bot", "Sales Lead, draft the reply", team, "Chibi", previous)).toEqual({ kind: "bot", bot: salesLead, prompt: "draft the reply", fresh: true });
    expect(resolveTarget("bot", "sales check pipeline", team, "Chibi", undefined)).toMatchObject({ bot: sales, prompt: "check pipeline" });
  });

  it("/bot with an unknown name lists the team", () => {
    expect(resolveTarget("bot", "Nobody do it", team, "Chibi", undefined)).toEqual({ kind: "unknown-bot", name: "Nobody", names: ["Chibi", "Sales", "Sales Lead"] });
  });

  it("/new starts a fresh thread with the default bot even mid-conversation", () => {
    expect(resolveTarget("new", "new topic", team, "Chibi", previous)).toMatchObject({ bot: chibi, fresh: true });
  });

  it("reports an empty team", () => {
    expect(resolveTarget(undefined, "hi", [], "Chibi", undefined)).toEqual({ kind: "no-bots" });
  });
});

describe("@atomic thread memory", () => {
  it("reads the newest @atomic reply's thread and ignores other participants", () => {
    const history = [
      { participant: "atomic.chat", metadata: { botId: "a", botName: "A", threadId: "1" } },
      { participant: "atomic.chat" },
      { participant: "atomic.chat", metadata: { botId: "b", botName: "B", threadId: "2" } },
      { participant: "github.copilot", metadata: { botId: "c", botName: "C", threadId: "3" } },
    ];
    expect(lastThread(history, "atomic.chat")).toEqual({ botId: "b", botName: "B", threadId: "2" });
    expect(lastThread([{ participant: "atomic.chat", metadata: { botId: 1 } }], "atomic.chat")).toBeUndefined();
  });
});

describe("@atomic message", () => {
  it("attaches referenced code under the request", () => {
    const text = buildChatMessage("explain this", [{ path: "src/a.ts", languageId: "typescript", code: "const a = 1;", startLine: 3, endLine: 3 }], { folder: "/repo", branch: "main" });
    expect(text).toBe(["explain this", "", "Repository: /repo", "Branch: main", "", "File: src/a.ts (line 3)", "```typescript", "const a = 1;", "```"].join("\n"));
  });

  it("asks for a review when only code is attached", () => {
    expect(buildChatMessage("  ", [], undefined)).toBe("Please review the attached code.");
  });
});
