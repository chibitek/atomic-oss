import { describe, expect, it } from "vitest";
import { planCreditSummary } from "./PlanCreditRow";

describe("plan credit line", () => {
  it("says how much of the month's credit is used, and when overage billing has started", () => {
    expect(planCreditSummary(undefined)).toBe("Monthly credit not tracked. Set it so Atomic knows when overage billing starts.");
    expect(planCreditSummary({ monthlyCreditUsd: 1000, spentUsd: 250.5, leftUsd: 749.5, billing: "subscription" }))
      .toBe("$250.5 of $1,000 credit used this month · $749.5 left");
    expect(planCreditSummary({ monthlyCreditUsd: 1000, spentUsd: 1004, leftUsd: 0, billing: "payPerUse" }))
      .toBe("$1,000 credit used up this month · now billed per use, after your other subscriptions");
  });
});
