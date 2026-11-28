import { describe, expect, it } from "vitest";
import { BADGE_CAP, badgeText } from "./badge-count";

describe("badgeText", () => {
  it("shows exact counts up to the cap", () => {
    expect(BADGE_CAP).toBe(10);
    expect(badgeText(0)).toBe("0");
    expect(badgeText(9)).toBe("9");
    expect(badgeText(10)).toBe("10");
  });
  it("shows 10+ above the cap, however large", () => {
    expect(badgeText(11)).toBe("10+");
    expect(badgeText(804)).toBe("10+");
  });
  it("is safe for junk input", () => {
    expect(badgeText(-3)).toBe("0");
    expect(badgeText(Number.NaN)).toBe("0");
    expect(badgeText(10.9)).toBe("10");
  });
});
