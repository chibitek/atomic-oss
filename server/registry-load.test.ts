import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { lastGoodPath, loadRegistry, RegistryUnreadableError } from "./registry-load.ts";

describe("loading a roster file", () => {
  let dir: string;
  let file: string;
  let warnings: string[];
  const load = () => loadRegistry<{ id: string }>(file, { warn: (message) => warnings.push(message), now: () => 42 });

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "registry-load-"));
    file = join(dir, "bots.json");
    warnings = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("treats a missing file as a new, empty roster and keeps no copy", () => {
    expect(load()).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("returns the records and keeps a copy of a good file", () => {
    writeFileSync(file, JSON.stringify([{ id: "a" }]));
    expect(load()).toEqual([{ id: "a" }]);
    expect(readFileSync(lastGoodPath(file), "utf8")).toBe(JSON.stringify([{ id: "a" }]));
    expect(warnings).toEqual([]);
  });

  it("refreshes the kept copy when the roster changed since the last start", () => {
    writeFileSync(file, JSON.stringify([{ id: "a" }]));
    load();
    writeFileSync(file, JSON.stringify([{ id: "a" }, { id: "b" }]));
    expect(load()).toEqual([{ id: "a" }, { id: "b" }]);
    expect(JSON.parse(readFileSync(lastGoodPath(file), "utf8"))).toHaveLength(2);
  });

  it.each([
    ["truncated JSON", '[{"id":"a"'],
    ["an empty file", ""],
    ["a value that is not a list", '{"id":"a"}'],
    ["a list holding something that is not a record", '[{"id":"a"},null]'],
  ])("falls back to the kept copy when the file is %s, and never reads it as empty", (_name, damaged) => {
    writeFileSync(file, JSON.stringify([{ id: "a" }]));
    load();
    writeFileSync(file, damaged);
    expect(load()).toEqual([{ id: "a" }]);
    expect(readFileSync(`${file}.unreadable-42`, "utf8")).toBe(damaged);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("last good start");
  });

  it("refuses to start when the file is damaged and no good copy exists", () => {
    writeFileSync(file, "{not json");
    expect(load).toThrow(RegistryUnreadableError);
    expect(readFileSync(file, "utf8")).toBe("{not json");
    expect(existsSync(`${file}.unreadable-42`)).toBe(true);
    expect(existsSync(lastGoodPath(file))).toBe(false);
  });

  it("refuses to start when both the file and the kept copy are damaged", () => {
    writeFileSync(file, "{not json");
    writeFileSync(lastGoodPath(file), "also not json");
    expect(load).toThrow(/will not start with an empty roster/);
  });
});
