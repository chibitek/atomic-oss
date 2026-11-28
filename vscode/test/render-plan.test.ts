import { describe, expect, it } from "vitest";

import { planRender } from "../src/render-plan";

const keyed = (...pairs: Array<[string, string]>) => pairs.map(([id, signature]) => ({ id, signature }));

describe("message render plan", () => {
  it("does nothing when the refresh brings the same messages", () => {
    const list = keyed(["1", "a"], ["2", "b"]);
    expect(planRender(list, keyed(["1", "a"], ["2", "b"])).unchanged).toBe(true);
  });

  it("keeps existing nodes, rebuilds changed ones and adds new ones", () => {
    const plan = planRender(keyed(["1", "a"], ["2", "b"]), keyed(["1", "a"], ["2", "b2"], ["3", "c"]));
    expect(plan).toEqual({ unchanged: false, items: [{ id: "1", reuse: true }, { id: "2", reuse: false }, { id: "3", reuse: false }], removed: [] });
  });

  it("drops the optimistic message once Atomic returns the stored one", () => {
    const plan = planRender(keyed(["1", "a"], ["pending-1", "hi"]), keyed(["1", "a"], ["m2", "hi"]));
    expect(plan.removed).toEqual(["pending-1"]);
    expect(plan.items).toEqual([{ id: "1", reuse: true }, { id: "m2", reuse: false }]);
  });

  it("notices a reorder even when every node is kept", () => {
    expect(planRender(keyed(["1", "a"], ["2", "b"]), keyed(["2", "b"], ["1", "a"])).unchanged).toBe(false);
  });
});
