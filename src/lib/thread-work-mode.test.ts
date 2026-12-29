import { describe, expect, it } from "vitest";
import { threadWorkMode } from "./thread-work-mode";

const bot = { approvalMode: "auto" as const, workspaceBypass: true, workModeWorkspaceOverride: true };

describe("the level in force in a conversation", () => {
  it("is GOD MODE while the workspace switch reaches it and nobody picked a level", () => {
    expect(threadWorkMode(bot, {})).toMatchObject({ approvalMode: "auto", workMode: "full", workModeWorkspaceOverride: true });
    expect(threadWorkMode({ ...bot, workspaceBypass: false }, {})).toMatchObject({ workMode: "auto", workModeWorkspaceOverride: false });
  });

  it("is the level picked on the conversation, or on its bot", () => {
    expect(threadWorkMode(bot, { approvalMode: "ask", approvalPicked: true })).toMatchObject({ workMode: "ask", workModeWorkspaceOverride: false });
    const picked = { ...bot, approvalMode: "edits" as const, approvalPicked: true, workModeWorkspaceOverride: false };
    expect(threadWorkMode(picked, {})).toMatchObject({ workMode: "edits", workModeWorkspaceOverride: false });
    // GOD MODE picked back in one conversation of that bot.
    expect(threadWorkMode(picked, { approvalPicked: false }).workMode).toBe("full");
  });

  it("keeps Plan as Plan", () => {
    expect(threadWorkMode(bot, { approvalMode: "plan" }).workMode).toBe("plan");
  });

  it("follows the bot-wide answer of a server from before picks", () => {
    expect(threadWorkMode({ approvalMode: "ask", workModeWorkspaceOverride: true }, {}).workMode).toBe("full");
    expect(threadWorkMode({ approvalMode: "ask" }, {}).workMode).toBe("ask");
  });
});
