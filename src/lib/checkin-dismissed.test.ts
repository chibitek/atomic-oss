import { describe, expect, it } from "vitest";
import { readDismissedCheckIns, rememberDismissedCheckIn } from "./checkin-dismissed";

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

describe("dismissed check-in cards", () => {
  it("remembers a dismissal across reads", () => {
    const store = memory();
    rememberDismissedCheckIn("a", store);
    rememberDismissedCheckIn("b", store);
    rememberDismissedCheckIn("a", store);
    expect(readDismissedCheckIns(store)).toEqual(["b", "a"]);
  });
  it("ignores corrupt storage", () => {
    const store = memory();
    store.setItem("atomic.checkin.dismissed", "{not json");
    expect(readDismissedCheckIns(store)).toEqual([]);
    store.setItem("atomic.checkin.dismissed", JSON.stringify([1, "x"]));
    expect(readDismissedCheckIns(store)).toEqual(["x"]);
  });
  it("keeps only the newest 500", () => {
    const store = memory();
    for (let i = 0; i < 510; i++) rememberDismissedCheckIn(String(i), store);
    const ids = readDismissedCheckIns(store);
    expect(ids).toHaveLength(500);
    expect(ids[0]).toBe("10");
  });
});
