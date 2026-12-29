import { describe, expect, it } from "vitest";

import { classifyEngineFailure, mayBeReplyFailure, replyEngineFailure } from "./engine-failure.ts";
import { decoratedReplyFailure, mayBeDecoratedReplyFailure, mayBeQuotaPage, quotaPageReply } from "./quota-page.ts";

describe("the quota page in every shape a subscription sends it (2026-12-16)", () => {
  const EXACT = "Usage Limit Reached\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours.";
  const NOW_Q = Date.parse("2026-12-16T20:38:00Z");
  const reset = NOW_Q + (5 * 24 + 12) * 3_600_000;

  it.each([
    ["Erick's exact text, one newline", EXACT],
    ["with a blank line between", EXACT.replace("\n", "\n\n")],
    ["in bold", "**Usage Limit Reached**\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours."],
    ["as a heading with an emoji", "## ⚠️ Usage Limit Reached\n\nYou have reached your current quota for this period. Your limit will reset in 5 days, 12 hours."],
    ["in a quote", "> Usage Limit Reached\n> You have reached your current quota for this period. Your limit will reset in 5 days, 12 hours."],
  ])("reads the page %s as a usage limit with its reset", (_name, text) => {
    for (const read of [decoratedReplyFailure, quotaPageReply]) {
      expect(read(text, NOW_Q)).toMatchObject({ kind: "usage_limited", resetAt: reset });
    }
    expect(classifyEngineFailure(text, NOW_Q)).toMatchObject({ kind: "usage_limited", resetAt: reset });
  });

  it("reads the plain page without any decoration through replyEngineFailure too", () => {
    expect(replyEngineFailure(EXACT, NOW_Q)).toMatchObject({ kind: "usage_limited", resetAt: reset });
  });

  it("holds the page back while it streams, however it is decorated", () => {
    for (const head of ["Usage Lim", "**Usage Limit Re", "## ⚠️ Usage Limit Reached", "**"]) expect(mayBeQuotaPage(head)).toBe(true);
    for (const head of ["", "   ", "Hello", "Usage is", "The usage limit"]) expect(mayBeQuotaPage(head)).toBe(false);
    expect(mayBeDecoratedReplyFailure("**Usage Limit Reached**")).toBe(true);
    expect(mayBeDecoratedReplyFailure("**Login expired")).toBe(true);
    expect(mayBeReplyFailure("Login expired")).toBe(true);
    expect(mayBeDecoratedReplyFailure("**Hello")).toBe(false);
  });

  it("does not read an answer that talks about the page, or one that is too long to be it", () => {
    expect(quotaPageReply("Usage limit reached is the message Codex shows; here is how Atomic handles it.", NOW_Q)).toBeNull();
    expect(quotaPageReply("You have reached your current quota for this period.", NOW_Q)).toBeNull();
    expect(quotaPageReply(EXACT + "\n" + "x".repeat(2_000), NOW_Q)).toBeNull();
    expect(quotaPageReply("", NOW_Q)).toBeNull();
  });
});
