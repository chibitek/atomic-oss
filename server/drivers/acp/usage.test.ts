import { expect, it } from "vitest";

import { acpTokenUsage } from "./usage.ts";

it.each([
  ["folds cache reads reported beside the input", { inputTokens: 5030, outputTokens: 3, cachedReadTokens: 152960, totalTokens: 157993 }, { input: 157990, output: 3, cachedInput: 152960 }],
  ["leaves input alone when the total shows cache reads inside it", { inputTokens: 1000, outputTokens: 10, cachedReadTokens: 800, totalTokens: 1010 }, { input: 1000, output: 10, cachedInput: 800 }],
  ["names no cached part when none is reported", { inputTokens: 900, outputTokens: 20, totalTokens: 920 }, { input: 900, output: 20 }],
  ["counts an output-only report", { outputTokens: 7 }, { input: 0, output: 7 }],
  ["reports nothing without counts", {}, null],
  ["reports nothing for a missing result", undefined, null],
])("%s", (_name, raw, expected) => {
  expect(acpTokenUsage(raw)).toEqual(expected);
});
