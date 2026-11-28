import { expect, it } from "vitest";
import { UNKNOWN_HARNESS_WEIGHT, harnessWeight } from "./harness-weights.ts";

it("weighs Atomic Engine like Hermes, which it runs on, not as an unknown harness", () => {
  expect(harnessWeight("atomicEngine")).toBe(harnessWeight("hermesAgent"));
  expect(harnessWeight("atomicEngine")).toBe(0.9);
  expect(harnessWeight("atomicEngine")).toBeGreaterThan(UNKNOWN_HARNESS_WEIGHT);
  expect(harnessWeight("atomicEngine", { atomicEngine: 0.7 })).toBe(0.7); // the weekly document still wins
});
