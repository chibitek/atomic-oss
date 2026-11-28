// Every Watch-Along string a person reads passes the house copy gate
// (docs/chibitek/anti-slop.md), warnings included.
import { describe, expect, it } from "vitest";

import { checkCopy } from "../../../server/anti-slop/checker.ts";
import en from "@/locales/en.json";

describe("Watch-Along copy", () => {
  const strings = Object.entries(en).filter(([key]) => key.startsWith("watch."));

  it("has strings to check", () => {
    expect(strings.length).toBeGreaterThan(10);
  });

  it.each(strings)("%s passes the copy gate", (_key, text) => {
    const report = checkCopy(text);
    expect(report.findings.map((finding) => `${finding.rule}: ${finding.match}`)).toEqual([]);
  });
});
