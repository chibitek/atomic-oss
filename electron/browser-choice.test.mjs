import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import {
  chooserProfiles,
  createBrowserOpener,
  defaultBrowserOf,
  detectBrowsers,
  launchFor,
  normalizeChoice,
  profileLabel,
  profilesFromLocalState,
} from "./browser-choice.mjs";

const LOCAL_STATE = JSON.stringify({
  profile: {
    profiles_order: ["Profile 2", "Default"],
    info_cache: {
      Default: { name: "Otter Lucent", user_name: "kevin@otterlucent.com", active_time: 200 },
      "Profile 2": { name: "Moveen", user_name: "kevin@moveen.com", active_time: 100 },
      "Guest Profile": { name: "Guest" },
      "../evil": { name: "nope" },
    },
  },
});

const home = "/Users/kevin";
const macFs = (files) => ({
  platform: "darwin",
  home,
  env: {},
  exists: (file) => Object.hasOwn(files, file),
  readFile: (file) => {
    if (!Object.hasOwn(files, file)) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return files[file];
  },
});

describe("browser profiles", () => {
  it("reads names and emails from Local State in the browser's order, without guest or odd folders", () => {
    expect(profilesFromLocalState(LOCAL_STATE)).toEqual([
      { directory: "Profile 2", name: "Moveen", email: "kevin@moveen.com", activeTime: 100 },
      { directory: "Default", name: "Otter Lucent", email: "kevin@otterlucent.com", activeTime: 200 },
    ]);
    expect(profilesFromLocalState("not json")).toEqual([]);
  });

  it("detects installed Chromium browsers on macOS with their profiles", () => {
    const browsers = detectBrowsers(macFs({
      "/Applications/Google Chrome.app": "",
      [path.posix.join(home, "Library", "Application Support", "Google", "Chrome", "Local State")]: LOCAL_STATE,
    }));
    expect(browsers).toHaveLength(1);
    expect(browsers[0]).toMatchObject({ id: "chrome", name: "Google Chrome", location: "/Applications/Google Chrome.app" });
    expect(browsers[0].profiles.map((profile) => profile.name)).toEqual(["Moveen", "Otter Lucent"]);
  });

  it("matches the system default browser by name", () => {
    const browsers = [{ id: "chrome", name: "Google Chrome", profiles: [] }];
    expect(defaultBrowserOf(browsers, "Google Chrome")?.id).toBe("chrome");
    expect(defaultBrowserOf(browsers, "Safari")).toBeNull();
  });

  it("opens one profile with --profile-directory, never through a shell", () => {
    expect(launchFor({ id: "chrome" }, "Profile 2", "https://accounts.google.com/x", "darwin")).toEqual({
      command: "/usr/bin/open",
      args: ["-n", "-a", "Google Chrome", "--args", "--profile-directory=Profile 2", "https://accounts.google.com/x"],
    });
    expect(launchFor({ id: "chrome", location: "C:\\Chrome\\chrome.exe" }, "Default", "https://a.test", "win32")).toEqual({
      command: "C:\\Chrome\\chrome.exe",
      args: ["--profile-directory=Default", "https://a.test"],
    });
    expect(() => launchFor({ id: "chrome" }, "../x;rm", "https://a.test", "darwin")).toThrow();
    expect(() => launchFor({ id: "chrome" }, "Default", "file:///etc/passwd", "darwin")).toThrow();
  });

  it("keeps only a well-formed saved choice", () => {
    expect(normalizeChoice({ browser: "chrome", profileDirectory: "Profile 2", profileName: "Moveen" })).toEqual({ browser: "chrome", profileDirectory: "Profile 2", profileName: "Moveen" });
    expect(normalizeChoice({ browser: "chrome", profileDirectory: "../x" })).toEqual({ browser: "default" });
    expect(normalizeChoice({ browser: "netscape", profileDirectory: "Default" })).toEqual({ browser: "default" });
    expect(normalizeChoice(null)).toEqual({ browser: "default" });
  });

  it("offers the most recently used profiles first in the one-time chooser", () => {
    const profiles = profilesFromLocalState(LOCAL_STATE);
    expect(chooserProfiles(profiles).map(profileLabel)).toEqual(["Otter Lucent (kevin@otterlucent.com)", "Moveen (kevin@moveen.com)"]);
    expect(chooserProfiles(Array.from({ length: 9 }, (_, i) => ({ directory: `Profile ${i}`, name: `P${i}` })))).toHaveLength(5);
  });
});

describe("opening a link", () => {
  const chrome = { id: "chrome", name: "Google Chrome", location: "/Applications/Google Chrome.app", profiles: profilesFromLocalState(LOCAL_STATE) };
  const opener = (overrides = {}) => {
    const calls = { launched: [], defaults: [], saved: [] };
    let saved = overrides.saved ?? null;
    const open = createBrowserOpener({
      platform: "darwin",
      readChoice: () => saved,
      writeChoice: (choice) => {
        saved = choice;
        calls.saved.push(choice);
      },
      detect: () => [chrome],
      systemDefaultName: () => overrides.defaultName ?? "Google Chrome",
      ask: overrides.ask ?? (async () => ({ choice: { browser: "chrome", profileDirectory: "Profile 2" }, remember: true })),
      openDefault: async (url) => {
        calls.defaults.push(url);
        return true;
      },
      launch: overrides.launch ?? (async (command, args) => void calls.launched.push([command, ...args])),
    });
    return { open, calls };
  };

  it("asks once which profile when the default browser has several, then remembers it", async () => {
    const ask = vi.fn(async () => ({ choice: { browser: "chrome", profileDirectory: "Profile 2" }, remember: true }));
    const { open, calls } = opener({ ask });
    // two sign-in tabs at once: one question, both in Moveen
    await Promise.all([open("https://a.test/1"), open("https://a.test/2")]);
    await open("https://a.test/3");
    expect(ask).toHaveBeenCalledTimes(1);
    expect(calls.saved).toEqual([{ browser: "chrome", profileDirectory: "Profile 2" }]);
    expect(calls.launched).toHaveLength(3);
    expect(calls.launched.every((call) => call.includes("--profile-directory=Profile 2"))).toBe(true);
    expect(calls.defaults).toEqual([]);
  });

  it("uses the system default without asking when the default browser is not a multi-profile Chromium", async () => {
    const ask = vi.fn();
    const { open, calls } = opener({ ask, defaultName: "Safari" });
    await open("https://a.test");
    expect(ask).not.toHaveBeenCalled();
    expect(calls.defaults).toEqual(["https://a.test"]);
  });

  it("follows a saved choice of the default browser", async () => {
    const { open, calls } = opener({ saved: { browser: "default" } });
    await open("https://a.test");
    expect(calls.defaults).toEqual(["https://a.test"]);
  });

  it("falls back to the default browser when the saved profile is gone or the launch fails", async () => {
    const gone = opener({ saved: { browser: "chrome", profileDirectory: "Profile 9" } });
    await gone.open("https://a.test");
    expect(gone.calls.defaults).toEqual(["https://a.test"]);

    const failing = opener({ saved: { browser: "chrome", profileDirectory: "Default" }, launch: async () => { throw new Error("no"); } });
    await failing.open("https://b.test");
    expect(failing.calls.defaults).toEqual(["https://b.test"]);
  });

  it("does not remember a choice made without Remember my choice", async () => {
    const ask = vi.fn(async () => ({ choice: { browser: "chrome", profileDirectory: "Default" }, remember: false }));
    const { open, calls } = opener({ ask });
    await open("https://a.test");
    await open("https://a.test");
    expect(ask).toHaveBeenCalledTimes(2);
    expect(calls.saved).toEqual([]);
  });
});

describe("browser profiles on Windows", () => {
  it("finds Chrome under Program Files and its profiles under LOCALAPPDATA", () => {
    const env = { PROGRAMFILES: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\k\\AppData\\Local" };
    const files = {
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe": "",
      "C:\\Users\\k\\AppData\\Local\\Google\\Chrome\\User Data\\Local State": LOCAL_STATE,
    };
    const browsers = detectBrowsers({
      platform: "win32",
      home: "C:\\Users\\k",
      env,
      exists: (file) => Object.hasOwn(files, file),
      readFile: (file) => files[file],
    });
    expect(browsers).toHaveLength(1);
    expect(browsers[0].location).toBe("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe");
    expect(browsers[0].profiles).toHaveLength(2);
  });
});
