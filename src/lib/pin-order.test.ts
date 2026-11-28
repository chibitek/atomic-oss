import { describe, expect, it } from "vitest";
import { dropPlace, movedPinKeys, orderedPins, pinOrderBody, placedPinKeys } from "./pin-order";

const bot = (id: string, builtin?: "chibi") => ({ kind: "bot" as const, id, bot: { builtin } });
const room = (id: string) => ({ kind: "room" as const, id, group: {} });
const keys = (entries: Array<{ kind: string; id: string }>) => entries.map((entry) => `${entry.kind}:${entry.id}`);

describe("pinned grid order", () => {
  const entries = [bot("chibi", "chibi"), bot("a"), room("r"), bot("b")];

  it("draws a pending order, Chibi first, with pins it does not name after it", () => {
    expect(keys(orderedPins(entries, null))).toEqual(["bot:chibi", "bot:a", "room:r", "bot:b"]);
    expect(keys(orderedPins(entries, ["bot:b", "bot:a"]))).toEqual(["bot:chibi", "bot:b", "bot:a", "room:r"]);
    expect(keys(orderedPins(entries, ["bot:gone", "room:r"]))).toEqual(["bot:chibi", "room:r", "bot:a", "bot:b"]);
  });

  it("moves one place, never past the ends and never Chibi", () => {
    expect(movedPinKeys(entries, "room:r", -1)).toEqual(["room:r", "bot:a", "bot:b"]);
    expect(movedPinKeys(entries, "room:r", 1)).toEqual(["bot:a", "bot:b", "room:r"]);
    expect(movedPinKeys(entries, "bot:a", -1)).toBeNull();
    expect(movedPinKeys(entries, "bot:b", 1)).toBeNull();
    expect(movedPinKeys(entries, "bot:chibi", 1)).toBeNull();
  });

  it("drops before or after a tile, and a drop on Chibi lands just after it", () => {
    expect(placedPinKeys(entries, "bot:b", "bot:a", "before")).toEqual(["bot:b", "bot:a", "room:r"]);
    expect(placedPinKeys(entries, "bot:a", "bot:b", "after")).toEqual(["room:r", "bot:b", "bot:a"]);
    expect(placedPinKeys(entries, "bot:b", "bot:chibi", "after")).toEqual(["bot:b", "bot:a", "room:r"]);
    expect(placedPinKeys(entries, "bot:a", "room:r", "before")).toBeNull();
    expect(placedPinKeys(entries, "bot:chibi", "bot:b", "after")).toBeNull();
  });

  it("builds the request body and reads the drop side", () => {
    expect(pinOrderBody(["room:r", "bot:a:b"])).toEqual({ order: [{ kind: "room", id: "r" }, { kind: "bot", id: "a:b" }] });
    expect(dropPlace(10, { left: 0, width: 40 })).toBe("before");
    expect(dropPlace(30, { left: 0, width: 40 })).toBe("after");
  });
});
