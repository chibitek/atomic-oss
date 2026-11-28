import { describe, expect, it } from "vitest";

import { filterSlash, slashQuery, SLASH_COMMANDS } from "../src/slash";

const names = (query: string) => filterSlash(query).map((command) => command.name);

describe("slash commands", () => {
  it("open only for a leading slash word", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/Ne")).toBe("ne");
    expect(slashQuery("/new ")).toBeUndefined();
    expect(slashQuery("hi /new")).toBeUndefined();
    expect(slashQuery("")).toBeUndefined();
  });

  it("list every command for a bare slash, in menu order", () => {
    expect(names("")).toEqual(["/new", "/bot", "/clear", "/atomic"]);
    expect(filterSlash("/")).toEqual([...SLASH_COMMANDS]);
  });

  it("match names by prefix first, then descriptions", () => {
    expect(names("n")).toEqual(["/new"]);
    expect(names("/cl")).toEqual(["/clear"]);
    expect(names("a")).toEqual(["/atomic"]);
    expect(names("same")).toEqual(["/clear"]);
    expect(names("switch")).toEqual(["/bot"]);
    expect(names("zzz")).toEqual([]);
  });
});
