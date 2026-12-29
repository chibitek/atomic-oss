// The built UI runs under a CSP without 'unsafe-eval' (shared/app-csp.ts).
// Zod's compiled parsers probe `new Function("")`, which that policy reports
// as a violation (scripts/testing/app-csp-ui.e2e.test.ts). The app entry turns
// the compiler off before anything parses.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { config, z } from "zod";

describe("Zod runs without eval in the app", () => {
  it("turns Zod's compiled parsers off", async () => {
    await import("./zod-jitless");
    expect(config().jitless).toBe(true);
  });

  it("object parsing then never builds a Function", async () => {
    await import("./zod-jitless");
    const spy = vi.spyOn(globalThis, "Function");
    try {
      const schema = z.object({ name: z.string(), count: z.number() });
      expect(schema.parse({ name: "a", count: 1 })).toEqual({ name: "a", count: 1 });
      expect(schema.safeParse({ name: 1 }).success).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("is the first import of the app entry", () => {
    const entry = readFileSync(new URL("../main.tsx", import.meta.url), "utf8");
    expect(entry.split("\n")[0]).toBe('import "./lib/zod-jitless";');
  });
});
