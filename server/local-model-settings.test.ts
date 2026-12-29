import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { LOCAL_MODEL_SETTINGS_FILE, LocalModelSettings } from "./local-model-settings.ts";

describe("LocalModelSettings", () => {
  const dirs: string[] = [];
  const dataDir = () => {
    const dir = mkdtempSync(join(tmpdir(), "omb-local-model-settings-"));
    dirs.push(dir);
    return dir;
  };
  afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

  it("is off, a workstation, until someone turns it on", () => {
    expect(new LocalModelSettings(dataDir()).runsOtherServices).toBe(false);
  });

  it("keeps the setting across a restart", () => {
    const dir = dataDir();
    const first = new LocalModelSettings(dir);
    first.setRunsOtherServices(true);
    expect(JSON.parse(readFileSync(join(dir, LOCAL_MODEL_SETTINGS_FILE), "utf8"))).toEqual({ version: 1, runsOtherServices: true });
    const second = new LocalModelSettings(dir);
    expect(second.runsOtherServices).toBe(true);
    second.setRunsOtherServices(false);
    expect(new LocalModelSettings(dir).runsOtherServices).toBe(false);
  });

  it("reads a damaged or foreign file as off", () => {
    const dir = dataDir();
    writeFileSync(join(dir, LOCAL_MODEL_SETTINGS_FILE), "{not json");
    expect(new LocalModelSettings(dir).runsOtherServices).toBe(false);
    writeFileSync(join(dir, LOCAL_MODEL_SETTINGS_FILE), JSON.stringify({ runsOtherServices: "yes" }));
    expect(new LocalModelSettings(dir).runsOtherServices).toBe(false);
  });
});
