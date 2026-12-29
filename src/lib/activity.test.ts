import { describe, expect, it } from "vitest";

import { ACTIVITY_WHATS, describeEntry, type ActivityEntry } from "./activity";

describe("Settings → Activity", () => {
  it("filters and names audit-log exports", () => {
    expect(ACTIVITY_WHATS).toContain("audit");
    const entry: ActivityEntry = {
      type: "admin", at: "2026-11-15T12:00:00.000Z", who: "This computer", what: "audit", action: "audit.exported",
      target: { kind: "log", id: "activity", name: "activity.csv" }, after: { log: "activity", format: "csv", rows: 3, truncated: false },
    };
    expect(describeEntry(entry)).toBe("Exported the audit log: activity.csv");
  });
});
