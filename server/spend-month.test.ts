// The spend cap's month is the calendar month in the workspace's time zone,
// not UTC's: the last evening of a month still counts against that month.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { assertWithinBudget, monthToDateSpend, noteSpend, resetSpendAlertsForTests, resetSpendCacheForTests, spendState } from "./spend.ts";
import { removeTempDir } from "./testing/cleanup.ts";
import { appendUsage, flushUsageLedger } from "./usage-ledger.ts";
import { wallClock, zonedInstant } from "../shared/zoned-time.ts";

const yes = () => true;
const NEW_YORK = "America/New_York";
const TOKYO = "Asia/Tokyo";
const cfg = { budgets: { monthlyUsd: 10, warnAtPercent: 80 } };

describe("the spend cap's month follows the workspace's time zone", () => {
  let dataDir: string;
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), "omb-spend-month-")); resetSpendCacheForTests(); resetSpendAlertsForTests(); });
  afterEach(async () => { await removeTempDir(dataDir); });

  const row = (at: string, costUsd: number) => ({
    at, botId: "b", botName: "B", threadId: `t-${at}`, instanceId: "claude", driverKind: "claudeAgent", model: "m",
    input: 10, output: 5, costUsd, trigger: { kind: "owner" as const },
  });
  const book = async (...rows: Array<ReturnType<typeof row>>) => { for (const each of rows) appendUsage(dataDir, each); await flushUsageLedger(dataDir); };

  it("west of UTC: 11:30 PM on the last day still counts in that month, 12:30 AM on the 1st starts the next", async () => {
    await book(
      row("2026-11-01T03:30:00.000Z", 100), // Oct 31, 11:30 PM in New York: October
      row("2026-11-10T15:00:00.000Z", 4),
      row("2026-12-01T00:10:00.000Z", 5), // Nov 30, 7:10 PM in New York, in UTC's December file
      row("2026-12-01T05:20:00.000Z", 2), // Dec 1, 12:20 AM in New York
    );
    // Nov 30, 11:30 PM in New York (already December in UTC)
    const lateNovember = new Date("2026-12-01T04:30:00.000Z");
    expect(spendState(cfg, dataDir, lateNovember, yes, NEW_YORK)).toMatchObject({ month: "2026-11", spentUsd: 9, exceeded: false });
    resetSpendCacheForTests();
    // Dec 1, 12:30 AM in New York
    const earlyDecember = new Date("2026-12-01T05:30:00.000Z");
    expect(spendState(cfg, dataDir, earlyDecember, yes, NEW_YORK)).toMatchObject({ month: "2026-12", spentUsd: 2 });
    resetSpendCacheForTests();
    // Read in UTC, as the cap used to: that evening is a new month with $5 spent, not November at $9.
    expect(monthToDateSpend(dataDir, lateNovember, "UTC")).toBe(5);
  });

  it("refuses at the cap on the last evening of the month instead of starting over at UTC midnight", async () => {
    await book(row("2026-11-20T15:00:00.000Z", 10));
    const lateNovember = new Date("2026-12-01T04:30:00.000Z");
    expect(() => assertWithinBudget(cfg, dataDir, lateNovember, yes, NEW_YORK)).toThrow(/monthly spend limit/);
    resetSpendCacheForTests();
    expect(() => assertWithinBudget(cfg, dataDir, new Date("2026-12-01T05:30:00.000Z"), yes, NEW_YORK)).not.toThrow();
  });

  it("east of UTC: the month turns at local midnight, while UTC is still in the old month", async () => {
    await book(
      row("2026-11-30T14:30:00.000Z", 3), // Nov 30, 11:30 PM in Tokyo
      row("2026-11-30T15:10:00.000Z", 6), // Dec 1, 12:10 AM in Tokyo, in UTC's November file
    );
    expect(spendState(cfg, dataDir, new Date("2026-11-30T14:40:00.000Z"), yes, TOKYO)).toMatchObject({ month: "2026-11", spentUsd: 3 });
    resetSpendCacheForTests();
    expect(spendState(cfg, dataDir, new Date("2026-11-30T15:30:00.000Z"), yes, TOKYO)).toMatchObject({ month: "2026-12", spentUsd: 6 });
  });

  it("counts a just-booked turn in its local month before the row lands", async () => {
    const now = new Date("2026-12-01T04:30:00.000Z");
    expect(monthToDateSpend(dataDir, now, NEW_YORK)).toBe(0);
    const booked = row("2026-12-01T04:29:00.000Z", 1.5);
    noteSpend(dataDir, booked, appendUsage(dataDir, booked), NEW_YORK);
    expect(monthToDateSpend(dataDir, now, NEW_YORK)).toBe(1.5);
    await flushUsageLedger(dataDir);
    await Promise.resolve();
    expect(monthToDateSpend(dataDir, now, NEW_YORK)).toBe(1.5);
    expect(monthToDateSpend(dataDir, new Date("2026-12-01T05:30:00.000Z"), NEW_YORK)).toBe(0);
  });

  it("finds local midnight on either side of a clock change", () => {
    expect(new Date(zonedInstant({ year: 2026, month: 11, day: 1, hour: 0, minute: 0, second: 0 }, NEW_YORK)).toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(new Date(zonedInstant({ year: 2026, month: 12, day: 1, hour: 0, minute: 0, second: 0 }, NEW_YORK)).toISOString()).toBe("2026-12-01T05:00:00.000Z");
    expect(wallClock(Date.parse("2026-12-01T04:30:00.000Z"), NEW_YORK)).toEqual({ year: 2026, month: 11, day: 30, hour: 23, minute: 30, second: 0 });
  });
});

describe("the spend cap's month uses the zone saved in Settings", () => {
  it("counts the last evening of a month in the saved zone when no zone is passed", async () => {
    const { saveConfig, ensureDirs, DATA_DIR } = await import("./config.ts");
    const { resetWorkspaceTimeZoneForTests } = await import("./workspace-time-zone.ts");
    const { rmSync } = await import("node:fs");
    const dataDir = mkdtempSync(join(tmpdir(), "omb-spend-zone-"));
    ensureDirs();
    resetSpendCacheForTests();
    try {
      saveConfig({ timeZone: NEW_YORK });
      appendUsage(dataDir, { at: "2026-11-01T03:30:00.000Z", botId: "b", botName: "B", threadId: "t-zone", instanceId: "claude", driverKind: "claudeAgent", model: "m", input: 10, output: 5, costUsd: 4, trigger: { kind: "owner" as const } });
      await flushUsageLedger(dataDir);
      // Oct 31, 11:30 PM in New York: October, whatever zone this computer is in.
      expect(spendState(cfg, dataDir, new Date("2026-11-01T03:45:00.000Z"), yes)).toMatchObject({ month: "2026-10", spentUsd: 4 });
      expect(spendState(cfg, dataDir, new Date("2026-11-01T05:00:00.000Z"), yes)).toMatchObject({ month: "2026-11", spentUsd: 0 });
    } finally {
      saveConfig({ timeZone: "" });
      rmSync(join(DATA_DIR, "config.json"), { force: true });
      resetWorkspaceTimeZoneForTests();
      await removeTempDir(dataDir);
    }
  });
});
