import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DATA_DIR, ensureDirs, loadConfig, saveConfig } from "./config.ts";

it("refuses to replace damaged workspace settings with a partial update", () => {
  ensureDirs();
  const file = join(DATA_DIR, "config.json");
  writeFileSync(file, '{"localVm":');
  expect(() => loadConfig()).toThrow(/left untouched/);
  expect(() => saveConfig({ profile: { name: "Alex" } })).toThrow(/left untouched/);
  expect(readFileSync(file, "utf8")).toBe('{"localVm":');
});

it("preserves other preferences and VM configuration when saving one setting", () => {
  ensureDirs();
  const file = join(DATA_DIR, "config.json");
  const saved = { localVm: { mode: "per-bot", maxInstances: 2 }, futureSetting: { keep: true } };
  writeFileSync(file, JSON.stringify(saved));
  saveConfig({ profile: { name: "Alex" } });
  const next = JSON.parse(readFileSync(file, "utf8"));
  expect(next.localVm).toEqual(saved.localVm);
  expect(next.futureSetting).toEqual(saved.futureSetting);
});

it("idle and automatic startup paths cannot delete existing VM disks", () => {
  const index = readFileSync(new URL("./index.ts", import.meta.url), "utf8");
  const idle = index.slice(index.indexOf("function localVmIdleFor"), index.indexOf("function releaseLocalVmThread"));
  expect(idle).toContain('containerComputerAction("stop"');
  expect(idle).not.toContain('containerComputerAction("remove"');
  const startup = index.slice(index.indexOf("async function readyLocalVmForTurn"), index.indexOf("async function readyLocalVmForTurn") + 6000);
  expect(startup).not.toContain('containerComputerAction("remove"');
});
