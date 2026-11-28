// Included monthly credit (Ollama Team $1,000, use it or lose it, then
// overage) counted against the real usage ledger on disk.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { monthToDateByInstance, planCredit, resetPlanCreditCache } from "./plan-credit.ts";
import { appendUsage, flushUsageLedger } from "./usage-ledger.ts";

let dataDir = "";
beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), "omb-plan-credit-"));
  resetPlanCreditCache();
});
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

async function turn(instanceId: string, costUsd: number | null, at: string) {
  await appendUsage(dataDir, {
    at, botId: "b1", botName: "Writer", threadId: "t1", instanceId, driverKind: "ollamaCloud", model: "kimi-k3",
    input: 1000, output: 200, costUsd, trigger: { kind: "owner" },
  });
}

describe("plan credit", () => {
  it("sums this month's cost per instance and ignores last month and unpriced turns", async () => {
    await turn("ollama-team", 400, "2026-11-03T12:00:00Z");
    await turn("ollama-team", 250.5, "2026-11-14T12:00:00Z");
    await turn("ollama-team", null, "2026-11-14T13:00:00Z");
    await turn("ollama-team", 900, "2026-10-30T12:00:00Z");
    await turn("ollama-pro", 3, "2026-11-10T12:00:00Z");
    await flushUsageLedger(dataDir);
    const spent = monthToDateByInstance(dataDir, new Date("2026-11-15T12:00:00Z"));
    expect(spent.get("ollama-team")).toBeCloseTo(650.5);
    expect(spent.get("ollama-pro")).toBe(3);
  });

  it("is a subscription while Team credit is left, and pay per use once it is used up", () => {
    const entry = { driver: "ollamaCloud", account: "ollamaCloud", planCreditUsd: 1000 };
    expect(planCredit("ollama-team", entry, new Map([["ollama-team", 650.5]])))
      .toEqual({ monthlyCreditUsd: 1000, spentUsd: 650.5, leftUsd: 349.5, billing: "subscription" });
    expect(planCredit("ollama-team", entry, new Map([["ollama-team", 1000]]))?.billing).toBe("payPerUse");
    expect(planCredit("ollama-team", entry, new Map([["ollama-team", 1200]])))
      .toEqual({ monthlyCreditUsd: 1000, spentUsd: 1200, leftUsd: 0, billing: "payPerUse" });
    // A new month starts from nothing: unused credit is not carried over.
    expect(planCredit("ollama-team", entry, new Map())?.billing).toBe("subscription");
  });

  it("tracks the main Ollama key too, and nothing without a figure or an included-credit plan", () => {
    expect(planCredit("ollamaCloud", { driver: "ollamaCloud", planCreditUsd: 1000 }, new Map([["ollamaCloud", 1001]]))?.billing).toBe("payPerUse");
    expect(planCredit("ollama-pro", { driver: "ollamaCloud", account: "ollamaCloud" }, new Map([["ollama-pro", 5000]]))).toBeUndefined();
    expect(planCredit("qwen", { driver: "openai-compat", account: "qwenCodingPlan", planCreditUsd: 50 }, new Map([["qwen", 99]]))).toBeUndefined();
    expect(planCredit("claude", { driver: "claudeAgent", planCreditUsd: 50 }, new Map())).toBeUndefined();
  });
});
