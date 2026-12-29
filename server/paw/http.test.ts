import { describe, expect, it } from "vitest";

import { shouldMountBuildPaw } from "./http.ts";

describe("shouldMountBuildPaw", () => {
  it("runs on whatever model the turn uses, free ones included", () => {
    expect(shouldMountBuildPaw({ personalBot: false, needsInterview: true })).toBe(true);
    expect(shouldMountBuildPaw({ personalBot: true, needsInterview: true })).toBe(false);
    expect(shouldMountBuildPaw({ runOn: "cloud", personalBot: false, needsInterview: true })).toBe(false);
    expect(shouldMountBuildPaw({ personalBot: false, needsInterview: false })).toBe(false);
  });
});
