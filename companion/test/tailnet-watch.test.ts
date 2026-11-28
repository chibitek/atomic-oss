import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { isTailnetIPv4 } from "../src/listener.ts";
import { createTailnetWatcher } from "../src/tailnet-watch.ts";

describe("tailnet watcher", () => {
  it("picks up a Tailscale rename without a restart and reports it once", async () => {
    let current: string | null = "ct---mac.tail1234.ts.net";
    const lines: string[] = [];
    const probed: string[] = [];
    const watcher = createTailnetWatcher({
      port: 8810,
      refresh: async () => {},
      name: () => current,
      address: () => "100.125.39.118",
      probe: async (origin) => {
        probed.push(origin);
        return origin.includes("ct-mac");
      },
      log: (line) => lines.push(line),
      now: () => 42,
    });

    expect((await watcher.check()).reachable).toBe(false);
    current = "ct-mac.tail1234.ts.net";
    const healed = await watcher.check();
    expect(healed).toEqual({
      name: "ct-mac.tail1234.ts.net",
      address: "100.125.39.118",
      reachable: true,
      checkedAt: 42,
      previousName: "ct---mac.tail1234.ts.net",
    });
    expect(probed).toEqual(["http://ct---mac.tail1234.ts.net:8810", "http://ct-mac.tail1234.ts.net:8810"]);
    expect(lines.filter((line) => line.includes("changed from"))).toHaveLength(1);
  });

  it("does not probe without a name and coalesces concurrent checks", async () => {
    let refreshes = 0;
    const watcher = createTailnetWatcher({
      port: 8810,
      refresh: async () => {
        refreshes += 1;
      },
      name: () => null,
      address: () => null,
      probe: async () => {
        throw new Error("must not probe");
      },
    });
    const [a, b] = await Promise.all([watcher.check(), watcher.check()]);
    expect(a).toBe(b);
    expect(a.reachable).toBeNull();
    expect(refreshes).toBe(1);
  });

  it("recognizes only 100.64/10 as a tailnet address", () => {
    expect(isTailnetIPv4("100.125.39.118")).toBe(true);
    expect(isTailnetIPv4("100.63.1.1")).toBe(false);
    expect(isTailnetIPv4("100.128.1.1")).toBe(false);
    expect(isTailnetIPv4("10.0.12.54")).toBe(false);
    expect(isTailnetIPv4("100.125.39")).toBe(false);
  });
});

describe("remote access never goes public", () => {
  // Tailnet only, auth always on: no code path may run `tailscale funnel`
  // or pass Funnel's flags to `tailscale serve`.
  const roots = ["companion/src", "server", "electron", "src/lib", "shared"];
  const files = roots.flatMap((root) =>
    readdirSync(root, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(c|m)?(t|j)sx?$/.test(file) && !/\.test\./.test(file))
      .map((file) => join(root, file)),
  );

  it("has no Funnel invocation anywhere in the shipped code", () => {
    expect(files.length).toBeGreaterThan(20);
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      expect(text, file).not.toMatch(/["'`]funnel["'`]/i);
      expect(text, file).not.toMatch(/--set-path.*funnel|serve\s+--funnel|AllowFunnel/i);
    }
  });
});
