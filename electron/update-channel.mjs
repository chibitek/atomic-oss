// Which update ring this install follows. "latest" (stable) for everyone;
// "beta" when someone turns on Settings > Updates > "Early updates (internal
// testers)". electron-updater's generic provider then reads beta-mac.yml
// instead of latest-mac.yml from the same feed (scripts/release-feed.mjs
// explains how the release scripts keep the two files).
//
// The choice is a plain file in userData, so it survives updates and stays on
// this computer only.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export const UPDATE_CHANNELS = ["latest", "beta"];
export const DEFAULT_UPDATE_CHANNEL = "latest";

/** The ring an install follows before anyone has chosen one. Windows starts
 * on Early updates: the Windows feed has no stable latest.yml until the
 * first Windows build is promoted, so a stable-ring Windows install would
 * never see an update. Beta is never behind stable (release:promote copies
 * a beta build to latest.yml), so this stays safe after that. A saved
 * choice, and an MDM UpdateChannel (managed-prefs.mjs), always win. */
export function defaultUpdateChannel(platform = process.platform) {
  return platform === "win32" ? "beta" : DEFAULT_UPDATE_CHANNEL;
}

export function normalizeUpdateChannel(value) {
  return UPDATE_CHANNELS.includes(value) ? value : DEFAULT_UPDATE_CHANNEL;
}

/** The saved channel; this platform's default when nothing (or anything
 * unreadable) is saved. */
export function readUpdateChannel(file, platform = process.platform) {
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, "utf8"))?.channel;
  } catch {
    return defaultUpdateChannel(platform);
  }
  return UPDATE_CHANNELS.includes(saved) ? saved : defaultUpdateChannel(platform);
}

export function writeUpdateChannel(file, channel) {
  if (!UPDATE_CHANNELS.includes(channel)) throw new Error(`unknown update channel ${channel}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ channel })}\n`, { mode: 0o600 });
  return channel;
}

// "Install updates automatically" (Settings > Updates): on unless someone
// turns it off. Its own file, so saving the channel never resets it.
export function readAutoUpdate(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"))?.autoUpdate !== false;
  } catch {
    return true;
  }
}

export function writeAutoUpdate(file, autoUpdate) {
  if (typeof autoUpdate !== "boolean") throw new Error("autoUpdate must be true or false");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ autoUpdate })}\n`, { mode: 0o600 });
  return autoUpdate;
}

/**
 * Point electron-updater at a channel. Its `channel` setter also turns on
 * allowDowngrade, which would offer a tester who switches back to stable an
 * OLDER build. Turn it back off: leaving the ring keeps the newer build until
 * stable passes it.
 */
export function applyUpdateChannel(updater, channel) {
  updater.channel = normalizeUpdateChannel(channel);
  updater.allowDowngrade = false;
  return updater.channel;
}
