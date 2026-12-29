import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { effectiveUpdateChannel, parseManagedPreferences, UNMANAGED } from "./managed-prefs.mjs";
import {
  DEFAULT_UPDATE_CHANNEL,
  applyUpdateChannel,
  defaultUpdateChannel,
  normalizeUpdateChannel,
  readAutoUpdate,
  readUpdateChannel,
  writeAutoUpdate,
  writeUpdateChannel,
} from "./update-channel.mjs";

const dirs = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "atomic-update-channel-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("update channel", () => {
  it("is stable for everyone until someone turns Early updates on", () => {
    expect(DEFAULT_UPDATE_CHANNEL).toBe("latest");
    expect(readUpdateChannel(join(scratch(), "missing.json"), "darwin")).toBe("latest");
  });

  it("starts Windows on Early updates until someone chooses, because Windows has no stable feed yet", () => {
    expect(defaultUpdateChannel("win32")).toBe("beta");
    expect(defaultUpdateChannel("darwin")).toBe("latest");
    expect(defaultUpdateChannel("linux")).toBe("latest");
    const dir = scratch();
    expect(readUpdateChannel(join(dir, "missing.json"), "win32")).toBe("beta");
    // an unreadable or unknown choice is no choice
    const file = join(dir, "update-channel.json");
    writeFileSync(file, '{"channel":"alpha"}');
    expect(readUpdateChannel(file, "win32")).toBe("beta");
    // a person's saved choice wins, stable included
    writeUpdateChannel(file, "latest");
    expect(readUpdateChannel(file, "win32")).toBe("latest");
    // and the organisation's MDM UpdateChannel wins over the default
    expect(effectiveUpdateChannel(readUpdateChannel(join(dir, "missing.json"), "win32"), parseManagedPreferences({ UpdateChannel: "stable" }))).toBe("latest");
    expect(effectiveUpdateChannel(readUpdateChannel(join(dir, "missing.json"), "win32"), UNMANAGED)).toBe("beta");
  });

  it("falls back to stable for anything it does not recognise", () => {
    const file = join(scratch(), "update-channel.json");
    for (const text of ["not json", "{}", '{"channel":"alpha"}', '{"channel":null}']) {
      writeFileSync(file, text);
      expect(readUpdateChannel(file, "darwin")).toBe("latest");
    }
    expect(normalizeUpdateChannel("beta")).toBe("beta");
    expect(normalizeUpdateChannel("BETA")).toBe("latest");
  });

  it("saves the choice privately and reads it back", () => {
    const file = join(scratch(), "nested", "update-channel.json");
    expect(writeUpdateChannel(file, "beta")).toBe("beta");
    expect(readUpdateChannel(file)).toBe("beta");
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ channel: "beta" });
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    writeUpdateChannel(file, "latest");
    expect(readUpdateChannel(file)).toBe("latest");
    expect(() => writeUpdateChannel(file, "alpha")).toThrow(/unknown update channel/);
  });

  it("installs updates automatically unless someone turned it off", () => {
    const dir = scratch();
    const file = join(dir, "update-auto.json");
    expect(readAutoUpdate(file)).toBe(true);
    for (const text of ["not json", "{}", '{"autoUpdate":"no"}']) {
      writeFileSync(file, text);
      expect(readAutoUpdate(file)).toBe(true);
    }
    expect(writeAutoUpdate(file, false)).toBe(false);
    expect(readAutoUpdate(file)).toBe(false);
    const fresh = join(dir, "nested", "update-auto.json");
    writeAutoUpdate(fresh, true);
    expect(statSync(fresh).mode & 0o777).toBe(0o600);
    // saving the channel leaves the choice alone
    writeUpdateChannel(join(dir, "update-channel.json"), "beta");
    expect(readAutoUpdate(file)).toBe(false);
    expect(() => writeAutoUpdate(file, "off")).toThrow(/true or false/);
  });

  it("points electron-updater at the channel without allowing a downgrade", () => {
    // electron-updater's channel setter turns allowDowngrade on as a side effect
    const updater = {
      _channel: null,
      allowDowngrade: false,
      get channel() { return this._channel; },
      set channel(value) { this._channel = value; this.allowDowngrade = true; },
    };
    expect(applyUpdateChannel(updater, "beta")).toBe("beta");
    expect(updater.allowDowngrade).toBe(false);
    // leaving the ring must not offer the older stable build
    expect(applyUpdateChannel(updater, "latest")).toBe("latest");
    expect(updater.allowDowngrade).toBe(false);
    expect(applyUpdateChannel(updater, "nonsense")).toBe("latest");
  });

  it("relies on the vendored generic provider reading `${channel}-mac.yml`", () => {
    const source = readFileSync(join(import.meta.dirname, "vendor", "electron-updater.cjs"), "utf8");
    // The provider derives the file from updater.channel; this pins the rule
    // the release scripts rely on (scripts/release-feed.mjs channelFile).
    expect(source).toContain("const result = this.updater.channel || this.configuration.channel;");
    expect(source).toContain("return `${channel}${this.getChannelFilePrefix()}`;");
    expect(source).toContain('return this.runtimeOptions.platform === "darwin" ? "-mac" : "";');
    expect(source).toContain("return `${channel}.yml`;");
  });
});
