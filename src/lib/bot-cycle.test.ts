import { describe, expect, it } from "vitest";

import { adjacentBot } from "./bot-cycle";

describe("adjacentBot", () => {
  const bots = ["a", "b", "c"];

  it("steps to the neighbour and wraps at either end", () => {
    expect(adjacentBot(bots, 1, 1)).toBe("c");
    expect(adjacentBot(bots, 2, 1)).toBe("a");
    expect(adjacentBot(bots, 0, -1)).toBe("c");
  });

  it("starts from the matching end when no bot is selected", () => {
    expect(adjacentBot(bots, -1, 1)).toBe("a");
    expect(adjacentBot(bots, -1, -1)).toBe("c");
  });

  it("has nothing to offer without bots", () => {
    expect(adjacentBot([], -1, 1)).toBeUndefined();
  });
});
