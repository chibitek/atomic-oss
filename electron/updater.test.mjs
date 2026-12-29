import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import localOriginModule from "./local-origin.cjs";

// The updater channels answer only the local UI (electron/local-origin.cjs).
localOriginModule.setLocalOrigin("http://127.0.0.1:8799");
const localEvent = { senderFrame: { url: "http://127.0.0.1:8799/" } };

const { updater, handlers, paths } = vi.hoisted(() => ({
  updater: { on: vi.fn(), downloadUpdate: vi.fn(), checkForUpdates: vi.fn(async () => null) },
  handlers: new Map(),
  paths: { userData: "/unused-updater-test-user-data" },
}));

vi.mock("electron", () => ({
  app: {
    isPackaged: true,
    getVersion: () => "0.1.121",
    getPath: (name) => (name === "userData" ? paths.userData : "/unused-updater-test-log"),
  },
  clipboard: { writeText: vi.fn() },
  ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
  powerMonitor: { getSystemIdleTime: () => 0 },
}));
vi.mock("node:module", () => ({
  createRequire: () => () => ({ autoUpdater: updater }),
}));

const { attachUpdaterWindow, channelsAvailableOn, registerUpdaterIpc, startUpdater } = await import("./updater.mjs");
const { parseManagedPreferences, UNMANAGED } = await import("./managed-prefs.mjs");

const originalResourcesPath = process.resourcesPath;
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  process.resourcesPath = originalResourcesPath;
});

it("stays idle and never checks when the package has no update feed", async () => {
  vi.useFakeTimers();
  const window = { webContents: { send: vi.fn() } };
  attachUpdaterWindow(window);
  process.resourcesPath = mkdtempSync(join(tmpdir(), "atomic-no-feed-"));
  try {
    await startUpdater({ readManaged: async () => UNMANAGED });
    expect(updater.on).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(window.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ status: "idle" });
  } finally {
    rmSync(process.resourcesPath, { recursive: true, force: true });
  }
});

it("sends updater progress to a reopened window without restarting the updater", async () => {
  vi.useFakeTimers();
  const first = { webContents: { send: vi.fn() } };
  const reopened = { webContents: { send: vi.fn() } };
  attachUpdaterWindow(first);
  registerUpdaterIpc();
  const feed = mkdtempSync(join(tmpdir(), "atomic-feed-"));
  writeFileSync(join(feed, "app-update.yml"), "provider: generic\n");
  process.resourcesPath = feed;
  await startUpdater({ readManaged: async () => UNMANAGED });
  rmSync(feed, { recursive: true, force: true });
  const listenerCount = updater.on.mock.calls.length;
  const timerCount = vi.getTimerCount();

  first.webContents.send.mockImplementation(() => { throw new Error("window destroyed"); });
  first.webContents.send.mockClear();
  attachUpdaterWindow(reopened);
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  updater.downloadUpdate.mockImplementation(async () => {
    emit("download-progress", { percent: 50 });
    emit("update-downloaded", { version: "2.0.0" });
    return ["/unused-staged-update.zip"];
  });

  await handlers.get("update:download")(localEvent);

  expect(first.webContents.send).not.toHaveBeenCalled();
  expect(reopened.webContents.send.mock.calls.map(([, state]) => state.status))
    .toEqual(["downloading", "downloading", ...(process.platform === "darwin" ? ["preparing"] : []), "downloaded"]);
  expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "downloaded", version: "2.0.0" });
  expect(updater.on.mock.calls).toHaveLength(listenerCount);
  // +1: the idle poll that restarts into the downloaded update (automatic updates default on)
  expect(vi.getTimerCount()).toBe(timerCount + 1);
});

/** A packaged app with a feed, as the updater sees it. */
async function withFeed(run) {
  const feed = mkdtempSync(join(tmpdir(), "atomic-feed-"));
  writeFileSync(join(feed, "app-update.yml"), "provider: generic\n");
  process.resourcesPath = feed;
  try {
    return await run();
  } finally {
    rmSync(feed, { recursive: true, force: true });
  }
}

it("never checks, downloads or installs when the organisation manages updates", async () => {
  vi.useFakeTimers();
  const window = { webContents: { send: vi.fn() } };
  attachUpdaterWindow(window);
  registerUpdaterIpc();
  updater.on.mockClear();
  updater.checkForUpdates.mockClear();
  updater.downloadUpdate.mockClear();
  const managed = parseManagedPreferences({ UpdateMode: "managed" });
  await withFeed(() => startUpdater({ readManaged: () => managed }));

  expect(updater.on).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
  expect(handlers.get("update:get-state")(localEvent)).toMatchObject({
    status: "idle",
    updatesManaged: true,
    managedChannel: null,
  });
  await handlers.get("update:check")(localEvent);
  await handlers.get("update:download")(localEvent);
  await handlers.get("update:install")(localEvent);
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
  expect(updater.checkForUpdates).not.toHaveBeenCalled();
  expect(updater.downloadUpdate).not.toHaveBeenCalled();
  expect(window.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ updatesManaged: true });
});

it("follows the update channel the organisation set, without offering a downgrade", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  // electron-updater's channel setter turns allowDowngrade on as a side effect
  let channel = null;
  Object.defineProperty(updater, "channel", {
    configurable: true,
    get: () => channel,
    set: (value) => { channel = value; updater.allowDowngrade = true; },
  });
  try {
    await withFeed(() => startUpdater({ readManaged: () => parseManagedPreferences({ UpdateChannel: "beta" }) }));
    expect(updater.channel).toBe("beta");
    expect(updater.allowDowngrade).toBe(false);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ updatesManaged: false, managedChannel: "beta" });

    await withFeed(() => startUpdater({ readManaged: () => parseManagedPreferences({ UpdateChannel: "stable" }) }));
    expect(updater.channel).toBe("latest");
    expect(updater.allowDowngrade).toBe(false);

    // no profile: the updater follows the person's own ring (stable by default)
    channel = null;
    await withFeed(() => startUpdater({ readManaged: () => UNMANAGED }));
    expect(updater.channel).toBe("latest");
    expect(updater.allowDowngrade).toBe(false);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ updatesManaged: false, managedChannel: null });
  } finally {
    delete updater.channel;
  }
});

it("stops updating itself when a profile switches updates to managed mid-session", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  let profile = UNMANAGED;
  updater.checkForUpdates.mockClear();
  await withFeed(() => startUpdater({ readManaged: () => profile }));
  // automatic updates are on by default, so a download installs at quit
  expect(updater.autoInstallOnAppQuit).toBe(true);

  await vi.advanceTimersByTimeAsync(15_000);
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);

  profile = parseManagedPreferences({ UpdateMode: "managed" });
  await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
  // a build staged before the switch must not install itself at quit
  expect(updater.autoInstallOnAppQuit).toBe(false);
  expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "idle", updatesManaged: true });

  await handlers.get("update:check")(localEvent);
  expect(updater.checkForUpdates).toHaveBeenCalledTimes(1);
});

it("keeps updating when the profile cannot be read", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  await withFeed(() => startUpdater({ readManaged: () => { throw new Error("plutil missing"); } }));
  expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ updatesManaged: false, managedChannel: null });
  expect(vi.getTimerCount()).toBe(2);
});

/** A fresh userData folder, so the saved ring starts at stable. */
async function withUserData(run) {
  paths.userData = mkdtempSync(join(tmpdir(), "atomic-user-data-"));
  try {
    return await run();
  } finally {
    // put the module's saved ring back to stable for the next test
    await startUpdater({ readManaged: async () => UNMANAGED }).catch(() => {});
    await handlers.get("update:set-channel")(localEvent, "latest").catch(() => {});
    await handlers.get("update:set-auto")(localEvent, true).catch(() => {});
    rmSync(paths.userData, { recursive: true, force: true });
    paths.userData = "/unused-updater-test-user-data";
  }
}

it("follows stable by default and switches to the internal ring from Settings", async () => {
  vi.useFakeTimers();
  const window = { webContents: { send: vi.fn() } };
  attachUpdaterWindow(window);
  registerUpdaterIpc();
  await withUserData(() => withFeed(async () => {
    await startUpdater({ readManaged: async () => UNMANAGED });
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ appVersion: "0.1.121", channel: "latest" });
    expect(updater.channel).toBe("latest");
    expect(updater.allowDowngrade).toBe(false);

    const next = await handlers.get("update:set-channel")(localEvent, "beta");
    expect(next).toMatchObject({ channel: "beta" });
    expect(updater.channel).toBe("beta");
    expect(updater.allowDowngrade).toBe(false);
    expect(readFileSync(join(paths.userData, "update-channel.json"), "utf8")).toContain('"beta"');
    expect(window.webContents.send.mock.calls.at(-1)?.[1]).toMatchObject({ channel: "beta" });

    await expect(handlers.get("update:set-channel")(localEvent, "alpha")).rejects.toThrow(/unknown update channel/);
    expect(() => handlers.get("update:set-channel")({ senderFrame: { url: "https://example.com/" } }, "latest"))
      .toThrow(/only available while using the local server/);
  }));
});

it("lets the organisation's UpdateChannel beat the Early updates switch and locks it", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  let profile = UNMANAGED;
  await withUserData(() => withFeed(async () => {
    await startUpdater({ readManaged: async () => profile });
    await handlers.get("update:set-channel")(localEvent, "beta");
    expect(updater.channel).toBe("beta");

    // the profile pins stable: the person's saved beta no longer counts
    profile = parseManagedPreferences({ UpdateChannel: "stable" });
    updater.checkForUpdates.mockClear();
    await handlers.get("update:check")(localEvent);
    expect(updater.channel).toBe("latest");
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ channel: "latest", managedChannel: "stable" });

    // and the switch is refused while the profile sets the channel
    const refused = await handlers.get("update:set-channel")(localEvent, "beta");
    expect(refused).toMatchObject({ channel: "latest", managedChannel: "stable" });
    expect(updater.channel).toBe("latest");
    expect(readFileSync(join(paths.userData, "update-channel.json"), "utf8")).toContain('"beta"');

    // a pinned beta ring wins over a person who chose stable
    profile = UNMANAGED;
    await handlers.get("update:set-channel")(localEvent, "latest");
    profile = parseManagedPreferences({ UpdateChannel: "beta" });
    await handlers.get("update:check")(localEvent);
    expect(updater.channel).toBe("beta");
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ channel: "beta", managedChannel: "beta" });

    // the profile drops the key: the person's own choice is back
    profile = UNMANAGED;
    await handlers.get("update:check")(localEvent);
    expect(updater.channel).toBe("latest");
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ channel: "latest", managedChannel: null });
  }));
});

it("never checks on either ring when updates are managed, even after the switch moves", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  updater.checkForUpdates.mockClear();
  updater.downloadUpdate.mockClear();
  const managed = parseManagedPreferences({ UpdateMode: "managed" });
  await withUserData(() => withFeed(async () => {
    await startUpdater({ readManaged: async () => managed });
    const state = await handlers.get("update:set-channel")(localEvent, "beta");
    expect(state).toMatchObject({ updatesManaged: true, channel: "beta" });
    await handlers.get("update:check")(localEvent);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    // managed with a pinned ring: still nothing on that ring either
    const pinned = parseManagedPreferences({ UpdateMode: "managed", UpdateChannel: "beta" });
    await startUpdater({ readManaged: async () => pinned });
    await handlers.get("update:check")(localEvent);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000);
    expect(updater.checkForUpdates).not.toHaveBeenCalled();
  }));
});

it("offers the Early updates switch where an internal ring exists: macOS and Windows, not Linux", () => {
  expect(channelsAvailableOn("darwin")).toBe(true);
  expect(channelsAvailableOn("win32")).toBe(true);
  expect(channelsAvailableOn("linux")).toBe(false);
});

it("downloads what an hourly check finds while automatic updates are on, and only checks once they are off", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED });
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ autoUpdate: true });
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(() => new Promise(() => {}));

    await vi.advanceTimersByTimeAsync(15_000);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);

    // off: saved, a download no longer installs itself at quit (macOS
    // always stages and installs at quit), and the next check only offers it
    await startUpdater({ readManaged: async () => UNMANAGED });
    updater.on.mock.calls.splice(0, updater.on.mock.calls.length - 6);
    const off = await handlers.get("update:set-auto")(localEvent, false);
    expect(off).toMatchObject({ autoUpdate: false });
    expect(JSON.parse(readFileSync(join(paths.userData, "update-auto.json"), "utf8"))).toEqual({ autoUpdate: false });
    expect(updater.autoInstallOnAppQuit).toBe(process.platform === "darwin");
    updater.downloadUpdate.mockClear();
    await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "available", version: "9.9.9" });
    expect(updater.downloadUpdate).not.toHaveBeenCalled();

    // back on with an update waiting: it downloads right away
    await handlers.get("update:set-auto")(localEvent, true);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(updater.autoInstallOnAppQuit).toBe(true);
    await expect(handlers.get("update:set-auto")(localEvent, "yes")).rejects.toThrow(/true or false/);
  }));
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("restarts into a downloaded update on its own once the computer has sat idle, while automatic updates are on", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  let idle = 0;
  updater.quitAndInstall = vi.fn();
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, systemIdleSeconds: () => idle });
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(async () => emit("update-downloaded", { version: "9.9.9" }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "downloaded", version: "9.9.9" });

    // someone is still using the computer: nothing happens
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    // five idle minutes: the next check restarts into the update
    idle = 5 * 60;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  }));
  updater.checkForUpdates.mockImplementation(async () => null);
});

// The failure behind "Atomic no longer updates and restarts itself": a copy
// macOS installed as root (the PKG) cannot be replaced by the signed-in
// person, so Squirrel opens an administrator-password dialog and, with nobody
// at the Mac, waits for it forever. The update never leaves "preparing" and
// the idle restart never runs (electron/update-privileges.mjs).
const ownedByRoot = { needsAdministrator: true, repairable: true, bundlePath: "/Applications/Atomic.app" };
const ownedByPerson = { needsAdministrator: false, repairable: false, bundlePath: "/Applications/Atomic.app" };

it("asks once, in the app, instead of opening a password dialog nobody answers, then updates and restarts on its own", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  let privileges = ownedByRoot;
  let idle = 0;
  const repair = vi.fn(async () => { privileges = ownedByPerson; });
  updater.quitAndInstall = vi.fn();
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, systemIdleSeconds: () => idle, privileges: () => privileges, repairPrivileges: repair });
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(async () => emit("update-downloaded", { version: "9.9.9" }));

    // the hourly check finds the update but must not start the download that
    // would raise the system dialog; the card asks for the one approval
    await vi.advanceTimersByTimeAsync(15_000);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({
      status: "available", version: "9.9.9", adminRequired: true, adminRepairable: true,
    });
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(updater.quitAndInstall).not.toHaveBeenCalled();

    // the person approves once: ownership is repaired and the download starts
    await handlers.get("update:allow-updates")(localEvent);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(repair).toHaveBeenCalledWith(ownedByRoot);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "downloaded", version: "9.9.9", adminRequired: false, adminRepairable: false });

    // from here on nobody has to be there: still in use, it waits; idle, it restarts
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(updater.quitAndInstall).not.toHaveBeenCalled();
    idle = 5 * 60;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(updater.quitAndInstall).toHaveBeenCalledTimes(1);
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("keeps the update waiting and says why when the administrator approval is cancelled", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  const repair = vi.fn(async () => { throw Object.assign(new Error("Approval was cancelled."), { cancelled: true }); });
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByRoot, repairPrivileges: repair });
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    await vi.advanceTimersByTimeAsync(15_000);
    await handlers.get("update:allow-updates")(localEvent);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({
      status: "available", adminRequired: true, adminRepairable: true, adminMessage: "Approval was cancelled.",
    });
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("cancelling twice stops cleanly each time: no download, no automatic retry, the button is offered again", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  const repair = vi.fn(async () => { throw Object.assign(new Error("Approval was cancelled."), { cancelled: true, detail: "User canceled. (-128)" }); });
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByRoot, repairPrivileges: repair });
    const logged = vi.fn();
    updater.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logged };
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    await vi.advanceTimersByTimeAsync(15_000);
    await handlers.get("update:allow-updates")(localEvent);
    await handlers.get("update:allow-updates")(localEvent);
    // one prompt per press, and nothing asks again on its own
    expect(repair).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2 * 60 * 60_000);
    expect(repair).toHaveBeenCalledTimes(2);
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(logged).not.toHaveBeenCalled();
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({
      status: "available", adminRequired: true, adminRepairable: true, adminMessage: "Approval was cancelled.",
    });
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("when the repair fails for a reason other than a refusal, logs what macOS said and installs through the standard path", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  const detail = "execution error: chown: /Applications/Atomic.app: Operation not permitted (1)";
  const repair = vi.fn(async () => { throw Object.assign(new Error("The administrator approval did not go through."), { cancelled: false, detail, exitCode: 1 }); });
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByRoot, repairPrivileges: repair });
    const logged = vi.fn();
    updater.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logged };
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(async () => emit("update-downloaded", { version: "9.9.9" }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "available", adminRequired: true, adminRepairable: true });

    await handlers.get("update:allow-updates")(localEvent);

    // the real reason is written to the updater log, once
    expect(repair).toHaveBeenCalledTimes(1);
    expect(logged).toHaveBeenCalledTimes(1);
    expect(logged.mock.calls[0][0]).toContain("[ownership-repair]");
    expect(logged.mock.calls[0][0]).toContain(detail);
    expect(logged.mock.calls[0][0]).toContain("osascript exit 1");
    expect(logged.mock.calls[0][0]).toContain("/Applications/Atomic.app");
    // and the update is not abandoned: the standard download runs
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    const after = handlers.get("update:get-state")(localEvent);
    expect(after).toMatchObject({ status: "downloaded", version: "9.9.9", adminRepairable: false });
    expect(after.adminMessage).toBeUndefined();

    // asking again would fail the same way, so it never does
    await handlers.get("update:allow-updates")(localEvent);
    expect(repair).toHaveBeenCalledTimes(1);
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("after a failed repair the Download button goes straight to the standard installer, not back to the repair", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  const repair = vi.fn(async () => { throw Object.assign(new Error("The administrator approval did not go through."), { cancelled: false, detail: "blocked" }); });
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByRoot, repairPrivileges: repair });
    updater.logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(15_000);
    // the person presses Download on the root-owned copy: the repair is tried once, fails, and the download starts
    void handlers.get("update:download")(localEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    // pressing it again goes to the same installer and never back to the repair
    void handlers.get("update:download")(localEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(repair).toHaveBeenCalledTimes(1);
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ adminRepairable: false });
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});

it("lets a person who is at the keyboard take the system's own prompt when one approval cannot fix the install", async () => {
  vi.useFakeTimers();
  registerUpdaterIpc();
  const emit = (name, payload) => {
    for (const [event, listener] of updater.on.mock.calls) {
      if (event === name) listener(payload);
    }
  };
  // a standard user: /Applications itself is not theirs to write
  const shared = { needsAdministrator: true, repairable: false, bundlePath: "/Applications/Atomic.app" };
  const repair = vi.fn();
  await withUserData(() => withFeed(async () => {
    updater.on.mockClear();
    await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => shared, repairPrivileges: repair });
    updater.checkForUpdates.mockImplementation(async () => emit("update-available", { version: "9.9.9" }));
    updater.downloadUpdate.mockReset();
    updater.downloadUpdate.mockImplementation(() => new Promise(() => {}));
    await vi.advanceTimersByTimeAsync(15_000);
    // nothing automatic: it would open a dialog on an idle Mac
    expect(updater.downloadUpdate).not.toHaveBeenCalled();
    expect(handlers.get("update:get-state")(localEvent)).toMatchObject({ status: "available", adminRequired: true, adminRepairable: false });
    // the person pressing Download is there to answer it
    void handlers.get("update:download")(localEvent);
    await vi.advanceTimersByTimeAsync(0);
    expect(updater.downloadUpdate).toHaveBeenCalledTimes(1);
    expect(repair).not.toHaveBeenCalled();
  }));
  await startUpdater({ readManaged: async () => UNMANAGED, privileges: () => ownedByPerson }).catch(() => {});
  updater.checkForUpdates.mockImplementation(async () => null);
});
