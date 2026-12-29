import { describe, expect, it } from "vitest";
import { FREE_SESSION_WARNING } from "../../shared/engine-tiers";
import { billingLabel, planNote, termsLabel } from "./billing-copy";

describe("billing copy", () => {
  it("says what an included monthly credit does, with or without a figure", () => {
    expect(termsLabel({ kind: "includedCredit", unusedCredit: "expires", afterCredit: "overage" }))
      .toBe("Subscription · monthly credit included, unused credit is lost at month end, then billed per use");
    expect(termsLabel({ kind: "includedCredit", monthlyCreditUsd: 1000, unusedCredit: "expires", afterCredit: "overage" }))
      .toBe("Subscription · $1,000 credit included each month, unused credit is lost at month end, then billed per use");
    expect(termsLabel({ kind: "includedCredit", unusedCredit: "rollsOver", afterCredit: "stops" }))
      .toBe("Subscription · monthly credit included, unused credit carries over, then paused until next month");
    expect(termsLabel({ kind: "flatPlan" })).toBeUndefined();
    expect(termsLabel({ kind: "perToken" })).toBeUndefined();
  });

  it("labels each provider by its terms, falling back to the plain billing line", () => {
    expect(billingLabel("subscription", "apiKey", "ollamaCloud")).toMatch(/^Subscription · monthly credit included/);
    expect(billingLabel("subscription", "apiKey", "qwenCodingPlan")).toBe("Subscription · uses your plan key");
    expect(billingLabel("subscription", "signIn", "claude")).toBe("Subscription · sign in with your account");
    expect(billingLabel("payPerUse", "apiKey", "anthropic")).toBe("Billed per use by the provider");
    expect(billingLabel("payPerUse", "apiKey")).toBe("Billed per use by the provider");
    expect(billingLabel("free", "apiKey")).toBe(FREE_SESSION_WARNING);
    expect(billingLabel("free", "apiKey", "groqFree")).toBe(FREE_SESSION_WARNING);
    expect(FREE_SESSION_WARNING).toBe("Using free may cause data from that session to be trained on by a vendor.");
    expect(planNote("ollamaCloud")).toContain("unused credit does not carry over");
  });
});
