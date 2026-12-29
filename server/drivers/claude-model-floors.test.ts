import { expect, it } from "vitest";

import { modelsForClaudeCli } from "./claude-model-floors.ts";
import { STATIC_CLAUDE_MODELS } from "./claude.ts";

const newest = ["claude-opus-5-6", "claude-sonnet-5-6"];
const ids = (version: Parameters<typeof modelsForClaudeCli>[1]) => modelsForClaudeCli(STATIC_CLAUDE_MODELS, version).options.map((option) => option.id);

it("offers Opus 5.6 and Sonnet 5.6 only on a Claude Code that can run them", () => {
  expect(ids([2, 1, 354])).toEqual(expect.arrayContaining(newest));
  expect(ids([2, 2, 0])).toEqual(expect.arrayContaining(newest));
  for (const version of [[2, 1, 353] as const, null]) {
    expect(ids(version)).not.toContain(newest[0]);
    expect(ids(version)).not.toContain(newest[1]);
    expect(ids(version)).toContain("claude-opus-5-5");
  }
});
