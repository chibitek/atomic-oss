import { describe, expect, it } from "vitest";

import { canTitle, routedThreadTitle, type TitleProvider } from "./thread-title.ts";

const provider = (reply: string | Error, calls: string[], name: string): TitleProvider => ({
  generateText: async () => {
    calls.push(name);
    if (reply instanceof Error) throw reply;
    return reply;
  },
});

describe("thread title routing", () => {
  it("names the thread on device and never asks the engine", async () => {
    const calls: string[] = [];
    const title = await routedThreadTitle({ onDevice: provider("Deploy the app", calls, "apple"), fallback: provider("Other", calls, "claude") }, "deploy it");
    expect(title).toBe("Deploy the app");
    expect(calls).toEqual(["apple"]);
  });

  it("falls back to the engine when on device fails or answers junk", async () => {
    for (const reply of [new Error("Turn on Apple Intelligence"), "", "x".repeat(200)]) {
      const calls: string[] = [];
      const title = await routedThreadTitle({ onDevice: provider(reply, calls, "apple"), fallback: provider("\"Fix the build.\"", calls, "claude") }, "fix");
      expect(title).toBe("Fix the build");
      expect(calls).toEqual(["apple", "claude"]);
    }
  });

  it("falls back when the on-device call runs long", async () => {
    const slow: TitleProvider = { generateText: (_prompt, options) => new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new Error("aborted")))) };
    const calls: string[] = [];
    expect(await routedThreadTitle({ onDevice: slow, fallback: provider("Plan the week", calls, "claude") }, "plan", 20)).toBe("Plan the week");
  });

  it("keeps the snippet when nothing can title", async () => {
    const calls: string[] = [];
    expect(await routedThreadTitle({ onDevice: provider(new Error("off"), calls, "apple"), fallback: null }, "x")).toBeNull();
    expect(canTitle({ onDevice: null, fallback: null })).toBe(false);
    expect(canTitle({ onDevice: {}, fallback: null })).toBe(false);
    expect(canTitle({ onDevice: provider("a", calls, "apple") })).toBe(true);
  });
});
