// Settings an organisation pushes to this Mac with an MDM profile (Addigy,
// Jamf, Intune...). macOS writes a configuration profile's preferences for
// the app's bundle id to /Library/Managed Preferences, root-owned, so a key
// found there is the organisation's choice and the person can't change it in
// Atomic. docs/chibitek/mdm/README.md lists the keys for admins.
//
// Keys Atomic reads:
//   UpdateMode    "self" (default) | "managed"  managed: Atomic never checks
//                 for or downloads updates; the MDM installs new versions.
//   UpdateChannel "stable" | "beta"             which update ring to follow.
//   GoogleSignIn  "required" | "suggested"      the setup wizard's first step:
//                 sign in with the company Google account (Gemini, Gmail,
//                 Calendar, Drive). required: setup cannot go on without it.
//   GoogleDomain  a domain like "example.invalid"   the Google account to use; the
//                 sign-in pages are pre-filled with it and another domain is
//                 refused with a plain warning.
//   PersonalBot   "allowed" (default) | "disabled"  disabled: no Private Bot
//                 can be created, and one that exists is hidden (never
//                 deleted). It never makes the Private Bot use company AI.
//                 The server reads it itself (server/personal-bot.ts).
//   PrivateBot    the same key under the Private Bot's current name; either
//                 may be used. When both are set, "disabled" wins.
//   PrivateBotChibiLink "allowed" (default) | "disabled"  disabled: the
//                 Private Bot and Chibi can't talk to each other, whatever the
//                 person's own setting says (server/personal-bot.ts).
//   NexusMemory   "always" | "optional" (default)  always: Settings > Memory >
//                 Always save to Nexus is on and the person can't turn it off.
//                 The server reads it itself (server/nexus-memory/settings.ts).
//   SubscriptionBots "auto" (default) | "off"  off: Atomic does not make a
//                 bot for each AI subscription the person signs in to
//                 (shared/subscription-bots.ts). Bots already made stay.
//                 The server reads it itself (server/index.ts).
//   PawTemplate   "empty" | "chibitek" | an https URL  the template a new
//                 PAW (Personal AI Workspace, ~/workspace/PAW) starts from
//                 (server/paw/templates.ts). A URL points at a template JSON
//                 file. Unset: Chibitek staff get Chibitek's, others empty.
//   HipaaMode     "on" | "off" (or a plist boolean)  HIPAA mode for the whole
//                 workspace (server/hipaa.ts): nothing about a person's words
//                 leaves the Mac, and nothing marked as patient data is written
//                 to Nexus (server/nexus-memory/policy.ts). Either value locks
//                 the Settings switch.
//   WatchAlongPublicTranscript "on" | "off" (or a plist boolean)  Watch-Along's
//                 public transcript page (server/watch-along/transcript-sources.ts).
//                 off: never read; on: allowed for people not signed in with
//                 Chibitek too. Off from any source (this, Settings, the remote
//                 flag) wins. The server reads it itself.
//   WatchAlongAppClient "on" | "off" (or a plist boolean)  the Android app
//                 client path inside that provider. off: never used. It is on
//                 only for Chibitek-signed-in people; on cannot widen that.
//   WatchAlongOnDeviceSpeech "on" | "off" (or a plist boolean)  Watch-Along's
//                 on-device speech: a transcript from the video's own sound,
//                 heard on the Mac. off: never used. On by default.
// Anything else in the profile is ignored, and so is a value Atomic does not
// recognise (the key then behaves as if the profile did not set it).
//
// Windows: the same keys, as REG_SZ values under the policy key
// HKLM\SOFTWARE\Policies\Chibitek\Atomic (computer-wide) and the same path
// under HKCU (the signed-in user's, which wins). Policies keys are writable
// only by administrators, so a value there is the organisation's choice, like
// a root-owned profile on a Mac. The Datto RMM component
// (scripts/rmm/datto-install-atomic.ps1) writes UpdateMode and UpdateChannel;
// docs/chibitek/windows.md lists them for admins.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/** electron-builder.yml appId: the preference domain a profile targets. */
export const MANAGED_PREFS_DOMAIN = "com.chibitek.atomic";
export const MANAGED_PREFS_ROOT = "/Library/Managed Preferences";

export const UPDATE_MODES = ["self", "managed"];
export const UPDATE_CHANNELS = ["stable", "beta"];
export const GOOGLE_SIGN_IN = ["required", "suggested"];
export const PERSONAL_BOT = ["allowed", "disabled"];
export const PRIVATE_BOT_CHIBI_LINK = ["allowed", "disabled"];
export const SUBSCRIPTION_BOTS = ["auto", "off"];
export const NEXUS_MEMORY = ["always", "optional"];
export const HIPAA_MODES = ["on", "off"];
const ON_OFF_KEYS = new Set(["HipaaMode", "WatchAlongPublicTranscript", "WatchAlongAppClient", "WatchAlongOnDeviceSpeech"]);
const KEYS = { UpdateMode: UPDATE_MODES, UpdateChannel: UPDATE_CHANNELS, GoogleSignIn: GOOGLE_SIGN_IN, GoogleDomain: null, PersonalBot: PERSONAL_BOT, PrivateBot: PERSONAL_BOT, PrivateBotChibiLink: PRIVATE_BOT_CHIBI_LINK, SubscriptionBots: SUBSCRIPTION_BOTS, PawTemplate: null, HipaaMode: HIPAA_MODES, NexusMemory: NEXUS_MEMORY, WatchAlongPublicTranscript: HIPAA_MODES, WatchAlongAppClient: HIPAA_MODES, WatchAlongOnDeviceSpeech: HIPAA_MODES };
export const PAW_TEMPLATES = ["empty", "chibitek"];

/** No profile: everything is the person's to decide. */
export const UNMANAGED = Object.freeze({
  updateMode: "self",
  updateChannel: null,
  googleSignIn: null,
  googleDomain: null,
  personalBot: "allowed",
  privateBotChibiLink: "allowed",
  subscriptionBots: "auto",
  nexusMemory: "optional",
  pawTemplate: null,
  hipaaMode: null,
  watchAlongPublicTranscript: null,
  watchAlongAppClient: null,
  watchAlongOnDeviceSpeech: null,
  locked: Object.freeze({ updateMode: false, updateChannel: false, googleSignIn: false, googleDomain: false, personalBot: false, privateBotChibiLink: false, subscriptionBots: false, pawTemplate: false, hipaaMode: false, nexusMemory: false, watchAlongPublicTranscript: false, watchAlongAppClient: false, watchAlongOnDeviceSpeech: false }),
  ignored: Object.freeze([]),
});

/**
 * The computer-wide file first, then the signed-in user's: a user-scoped
 * profile is the more specific one, so its keys win.
 */
export function managedPreferenceFiles({ user = safeUserName(), root = MANAGED_PREFS_ROOT } = {}) {
  const files = [join(root, `${MANAGED_PREFS_DOMAIN}.plist`)];
  if (user && !user.includes("/") && user !== "." && user !== "..") {
    files.push(join(root, user, `${MANAGED_PREFS_DOMAIN}.plist`));
  }
  return files;
}

function safeUserName() {
  try {
    return userInfo().username;
  } catch {
    return "";
  }
}

/** A bare DNS domain ("example.invalid"), lower-cased; anything else is ignored. */
export function normalizeDomain(value) {
  if (typeof value !== "string") return null;
  const domain = value.trim().toLowerCase().replace(/^@/, "");
  return /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ? domain : null;
}

/** A built-in PAW template name, or an https URL; anything else is ignored. */
export function normalizePawTemplate(value) {
  if (typeof value !== "string") return null;
  const raw = value.trim();
  if (PAW_TEMPLATES.includes(raw.toLowerCase())) return raw.toLowerCase();
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && raw.length <= 2000 ? url.toString() : null;
  } catch {
    return null;
  }
}

/** "on" / "off", or a plist boolean; anything else is ignored. */
export function normalizeHipaaMode(value) {
  if (value === true) return "on";
  if (value === false) return "off";
  if (typeof value !== "string") return null;
  const choice = value.trim().toLowerCase();
  if (choice === "true" || choice === "1") return "on";
  if (choice === "false" || choice === "0") return "off";
  return HIPAA_MODES.includes(choice) ? choice : null;
}

function normalizeChoice(value, allowed) {
  if (typeof value !== "string") return null;
  const choice = value.trim().toLowerCase();
  return allowed.includes(choice) ? choice : null;
}

/**
 * Turn the merged profile dictionary into the settings Atomic applies. A key
 * is locked only when it holds a value Atomic understands; a typo in the
 * profile must not silently switch updates off.
 */
export function parseManagedPreferences(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return UNMANAGED;
  const ignored = [];
  const pick = (key) => {
    if (!Object.hasOwn(raw, key)) return null;
    const value = key === "PawTemplate" ? normalizePawTemplate(raw[key])
      : ON_OFF_KEYS.has(key) ? normalizeHipaaMode(raw[key])
      : KEYS[key] ? normalizeChoice(raw[key], KEYS[key]) : normalizeDomain(raw[key]);
    if (value == null) ignored.push(key);
    return value;
  };
  const updateMode = pick("UpdateMode");
  const updateChannel = pick("UpdateChannel");
  const googleSignIn = pick("GoogleSignIn");
  const googleDomain = pick("GoogleDomain");
  // PersonalBot is the original key; PrivateBot is the same setting under the
  // bot's current name. Both are accepted, and the stricter value wins.
  const legacyBot = pick("PersonalBot");
  const privateBot = pick("PrivateBot");
  const personalBot = legacyBot === "disabled" || privateBot === "disabled" ? "disabled" : legacyBot ?? privateBot;
  const privateBotChibiLink = pick("PrivateBotChibiLink");
  const nexusMemory = pick("NexusMemory");
  const subscriptionBots = pick("SubscriptionBots");
  const pawTemplate = pick("PawTemplate");
  const hipaaMode = pick("HipaaMode");
  const watchAlongPublicTranscript = pick("WatchAlongPublicTranscript");
  const watchAlongAppClient = pick("WatchAlongAppClient");
  const watchAlongOnDeviceSpeech = pick("WatchAlongOnDeviceSpeech");
  return {
    updateMode: updateMode ?? "self",
    updateChannel,
    googleSignIn,
    googleDomain,
    personalBot: personalBot ?? "allowed",
    privateBotChibiLink: privateBotChibiLink ?? "allowed",
    subscriptionBots: subscriptionBots ?? "auto",
    nexusMemory: nexusMemory ?? "optional",
    pawTemplate,
    hipaaMode,
    watchAlongPublicTranscript,
    watchAlongAppClient,
    watchAlongOnDeviceSpeech,
    locked: {
      updateMode: updateMode != null, updateChannel: updateChannel != null, googleSignIn: googleSignIn != null, googleDomain: googleDomain != null,
      personalBot: personalBot != null, privateBotChibiLink: privateBotChibiLink != null, subscriptionBots: subscriptionBots != null, pawTemplate: pawTemplate != null, hipaaMode: hipaaMode != null, nexusMemory: nexusMemory != null,
      watchAlongPublicTranscript: watchAlongPublicTranscript != null, watchAlongAppClient: watchAlongAppClient != null,
      watchAlongOnDeviceSpeech: watchAlongOnDeviceSpeech != null,
    },
    ignored,
  };
}

const execFileAsync = promisify(execFile);

/** macOS's own converter; managed preference files are often binary plists.
 * Asynchronous: Electron runtime modules never block on a subprocess. */
export async function readPlistWithPlutil(file) {
  const run = async (args) => (await execFileAsync("/usr/bin/plutil", args, { encoding: "utf8", timeout: 5_000 })).stdout;
  try {
    return JSON.parse(await run(["-convert", "json", "-o", "-", file]));
  } catch {
    // A profile can carry dates or data that JSON can't hold, which fails
    // the whole conversion (and `-extract <key> json` too). Every key Atomic
    // reads is a string, so pull each one out raw instead.
    const values = {};
    for (const key of Object.keys(KEYS)) {
      try {
        values[key] = (await run(["-extract", key, "raw", "-o", "-", file])).replace(/\n$/, "");
      } catch {
        // key absent, or not a string
      }
    }
    return values;
  }
}

/** The Windows policy keys, computer-wide first: the user's key wins. */
export const WINDOWS_POLICY_KEYS = Object.freeze([
  "HKLM\\SOFTWARE\\Policies\\Chibitek\\Atomic",
  "HKCU\\SOFTWARE\\Policies\\Chibitek\\Atomic",
]);

/**
 * `reg query <key>` output as { name: value } for the string values Atomic
 * reads. Other value types and names are left out.
 */
export function parseRegQuery(output) {
  const values = {};
  for (const line of String(output ?? "").split(/\r?\n/)) {
    const match = /^\s+(\S+)\s+REG_(?:SZ|EXPAND_SZ)\s+(.*?)\s*$/.exec(line);
    if (match && Object.hasOwn(KEYS, match[1])) values[match[1]] = match[2];
  }
  return values;
}

/** reg.exe from System32 (never a PATH lookup); a missing key exits 1,
 * which reads as no values. Asynchronous, like the plutil reader. */
export async function readRegistryKey(key, env = process.env) {
  const reg = `${env.SystemRoot || env.windir || "C:\\Windows"}\\System32\\reg.exe`;
  try {
    const { stdout } = await execFileAsync(reg, ["query", key], { encoding: "utf8", timeout: 5_000, windowsHide: true });
    return parseRegQuery(stdout);
  } catch {
    return {};
  }
}

/**
 * Read the organisation's settings for this app. Never throws: an unreadable
 * profile leaves Atomic unmanaged, exactly as on a Mac with no MDM at all.
 */
export async function readManagedPreferences({
  platform = process.platform,
  files = managedPreferenceFiles(),
  exists = existsSync,
  readPlist = readPlistWithPlutil,
  registryKeys = WINDOWS_POLICY_KEYS,
  readRegistry = readRegistryKey,
} = {}) {
  if (platform === "win32") {
    const merged = {};
    for (const key of registryKeys) {
      try {
        const values = await readRegistry(key);
        if (values && typeof values === "object" && !Array.isArray(values)) Object.assign(merged, values);
      } catch {
        // unreadable: treat as absent
      }
    }
    return parseManagedPreferences(merged);
  }
  if (platform !== "darwin") return UNMANAGED;
  const merged = {};
  for (const file of files) {
    try {
      if (!exists(file)) continue;
      const values = await readPlist(file);
      if (values && typeof values === "object" && !Array.isArray(values)) Object.assign(merged, values);
    } catch {
      // unreadable: treat as absent
    }
  }
  return parseManagedPreferences(merged);
}

/** UpdateChannel names the ring the way admins say it; electron-updater
 * names it after the feed file (latest-mac.yml, beta-mac.yml). */
export function updaterChannelFor(updateChannel) {
  if (updateChannel === "stable") return "latest";
  if (updateChannel === "beta") return "beta";
  return null;
}

/**
 * The ring the updater follows: the organisation's when it set one, else the
 * person's own choice (Settings > Updates > Early updates, saved by
 * electron/update-channel.mjs). electron/updater.mjs follows this, so a
 * managed Mac can't switch rings from Settings.
 */
export function effectiveUpdateChannel(savedChannel, managed = UNMANAGED) {
  return updaterChannelFor(managed?.updateChannel) ?? savedChannel;
}

/** What the renderer is told: plain data, no file paths. */
export function updatePolicy(managed = UNMANAGED) {
  return {
    updatesManaged: managed.updateMode === "managed",
    managedChannel: managed.locked?.updateChannel ? managed.updateChannel : null,
  };
}

/** What the setup wizard is told: plain data, no file paths. These are
 * defaults for setup, never limits: every other plan stays addable. */
export function setupPolicy(managed = UNMANAGED) {
  return {
    googleSignIn: managed?.googleSignIn ?? null,
    googleDomain: managed?.googleDomain ?? null,
  };
}
