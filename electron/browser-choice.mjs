// Which browser, and which of its profiles, Atomic opens web pages in.
//
// macOS and Windows hand a link to the default browser, and Chrome opens it
// in whichever profile was used last. A person with a work profile and a
// personal one then signs in to a work account from the wrong profile (Kevin,
// 0.1.123: Atomic's sign-in tabs opened in "Otter Lucent" instead of
// "Moveen"). So:
//   - a saved choice wins: the system default, or one profile of Chrome,
//     Edge or Brave, opened with --profile-directory;
//   - with no choice yet, and a default browser that has two or more
//     profiles, Atomic asks once which one, and remembers it;
//   - Settings > General changes it later.
// Profiles come from the browser's own "Local State" file (profile.info_cache):
// names and the signed-in email only, read on demand, never stored elsewhere.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CHROMIUM_BROWSERS = Object.freeze([
  {
    id: "chrome",
    name: "Google Chrome",
    mac: { app: "Google Chrome", data: ["Google", "Chrome"] },
    win: { data: ["Google", "Chrome", "User Data"], exe: ["Google", "Chrome", "Application", "chrome.exe"] },
  },
  {
    id: "edge",
    name: "Microsoft Edge",
    mac: { app: "Microsoft Edge", data: ["Microsoft Edge"] },
    win: { data: ["Microsoft", "Edge", "User Data"], exe: ["Microsoft", "Edge", "Application", "msedge.exe"] },
  },
  {
    id: "brave",
    name: "Brave",
    mac: { app: "Brave Browser", data: ["BraveSoftware", "Brave-Browser"] },
    win: { data: ["BraveSoftware", "Brave-Browser", "User Data"], exe: ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"] },
  },
]);

/** A profile folder name as Chromium writes it ("Default", "Profile 2"). */
const PROFILE_DIRECTORY = /^[\w .-]{1,64}$/;

export const DEFAULT_CHOICE = Object.freeze({ browser: "default" });

/** A saved choice, or the default when it is missing or malformed. */
export function normalizeChoice(raw) {
  if (!raw || typeof raw !== "object") return DEFAULT_CHOICE;
  if (raw.browser === "default") return DEFAULT_CHOICE;
  const browser = CHROMIUM_BROWSERS.find((entry) => entry.id === raw.browser);
  if (!browser || typeof raw.profileDirectory !== "string" || !PROFILE_DIRECTORY.test(raw.profileDirectory)) return DEFAULT_CHOICE;
  return {
    browser: browser.id,
    profileDirectory: raw.profileDirectory,
    ...(typeof raw.profileName === "string" ? { profileName: raw.profileName.slice(0, 120) } : {}),
  };
}

/** Profiles listed in a Chromium "Local State" file, in the browser's order. */
export function profilesFromLocalState(text) {
  let state;
  try {
    state = JSON.parse(text);
  } catch {
    return [];
  }
  const cache = state?.profile?.info_cache;
  if (!cache || typeof cache !== "object") return [];
  const order = Array.isArray(state.profile.profiles_order) ? state.profile.profiles_order : [];
  const rank = (directory) => {
    const at = order.indexOf(directory);
    return at === -1 ? Number.MAX_SAFE_INTEGER : at;
  };
  return Object.entries(cache)
    .filter(([directory, info]) => PROFILE_DIRECTORY.test(directory) && info && typeof info === "object" && !/^(Guest|System) Profile$/.test(directory))
    .map(([directory, info]) => ({
      directory,
      name: typeof info.name === "string" && info.name.trim() ? info.name.trim() : directory,
      ...(typeof info.user_name === "string" && info.user_name.includes("@") ? { email: info.user_name } : {}),
      ...(typeof info.active_time === "number" ? { activeTime: info.active_time } : {}),
    }))
    .sort((a, b) => rank(a.directory) - rank(b.directory) || a.name.localeCompare(b.name));
}

/** Paths in the target platform's own form, so a check for macOS reads the
 * same on any host (and Windows paths keep their backslashes). */
const pathsFor = (platform) => (platform === "win32" ? path.win32 : path.posix);

function hostPaths({ platform, home, env }) {
  const p = pathsFor(platform);
  if (platform === "darwin") {
    return {
      dataRoot: p.join(home, "Library", "Application Support"),
      appRoots: ["/Applications", p.join(home, "Applications")],
    };
  }
  if (platform === "win32") {
    return {
      dataRoot: env.LOCALAPPDATA ?? p.join(home, "AppData", "Local"),
      exeRoots: [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA ?? p.join(home, "AppData", "Local")].filter(Boolean),
    };
  }
  return null;
}

/** Where a browser is installed, or null: the .app on macOS, the .exe on Windows. */
function installedAt(browser, host, platform, exists) {
  const p = pathsFor(platform);
  if (platform === "darwin") {
    for (const root of host.appRoots) {
      const app = p.join(root, `${browser.mac.app}.app`);
      if (exists(app)) return app;
    }
    return null;
  }
  for (const root of host.exeRoots) {
    const exe = p.join(root, ...browser.win.exe);
    if (exists(exe)) return exe;
  }
  return null;
}

/** Chromium browsers installed here, each with its profiles. macOS and
 * Windows only; elsewhere links go to the system's default browser. */
export function detectBrowsers({
  platform = process.platform,
  home = os.homedir(),
  env = process.env,
  exists = fs.existsSync,
  readFile = (file) => fs.readFileSync(file, "utf8"),
} = {}) {
  const host = hostPaths({ platform, home, env });
  if (!host) return [];
  const found = [];
  for (const browser of CHROMIUM_BROWSERS) {
    const location = installedAt(browser, host, platform, exists);
    if (!location) continue;
    const p = pathsFor(platform);
    const dataDir = p.join(host.dataRoot, ...(platform === "darwin" ? browser.mac.data : browser.win.data));
    let profiles = [];
    try {
      profiles = profilesFromLocalState(readFile(p.join(dataDir, "Local State")));
    } catch {
      // never opened, or unreadable: it still opens in its own default profile
    }
    found.push({ id: browser.id, name: browser.name, location, profiles });
  }
  return found;
}

/** The detected browser the system opens links in, matched by its name
 * ("Google Chrome", "Microsoft Edge", "Brave Browser"), or null. */
export function defaultBrowserOf(browsers, systemDefaultName) {
  const name = String(systemDefaultName ?? "").toLowerCase();
  if (!name) return null;
  return browsers.find((browser) => {
    const entry = CHROMIUM_BROWSERS.find((candidate) => candidate.id === browser.id);
    return [entry?.name, entry?.mac.app].some((label) => label && name.includes(label.toLowerCase()));
  }) ?? null;
}

/** The program and arguments that open `url` in one browser profile. Never
 * a shell: the URL and the folder name are single arguments. */
export function launchFor(browser, profileDirectory, url, platform = process.platform) {
  if (!PROFILE_DIRECTORY.test(profileDirectory)) throw new Error("Invalid browser profile");
  if (!/^https?:\/\//i.test(url)) throw new Error("Only web links open in a browser profile");
  if (platform === "darwin") {
    const entry = CHROMIUM_BROWSERS.find((candidate) => candidate.id === browser.id);
    // -n: a running browser ignores --args, so a new launch hands the link
    // to it with the profile named; the browser keeps one process.
    return { command: "/usr/bin/open", args: ["-n", "-a", entry.mac.app, "--args", `--profile-directory=${profileDirectory}`, url] };
  }
  if (platform === "win32") return { command: browser.location, args: [`--profile-directory=${profileDirectory}`, url] };
  throw new Error("Browser profiles are supported on macOS and Windows");
}

/** The profiles a one-time chooser offers: the most recently used few (a
 * native dialog holds only so many buttons; Settings lists them all). */
export function chooserProfiles(profiles, limit = 5) {
  return [...profiles].sort((a, b) => (b.activeTime ?? 0) - (a.activeTime ?? 0)).slice(0, limit);
}

/** "Moveen (kevin@moveen.com)" for a chooser. */
export function profileLabel(profile) {
  return profile.email && profile.email !== profile.name ? `${profile.name} (${profile.email})` : profile.name;
}

/**
 * Opens web links where the person wants them. `ask` shows the one-time
 * chooser and resolves to { choice, remember } or null (cancelled: use the
 * system default this time). Concurrent links wait on one question.
 */
export function createBrowserOpener({
  platform = process.platform,
  readChoice,
  writeChoice,
  detect = () => detectBrowsers({ platform }),
  systemDefaultName = () => "",
  ask = async () => null,
  openDefault,
  launch,
}) {
  let asking = null;

  const resolveChoice = async () => {
    const saved = readChoice();
    if (saved) return { choice: normalizeChoice(saved), browsers: null };
    if (platform !== "darwin" && platform !== "win32") return { choice: DEFAULT_CHOICE, browsers: null };
    const browsers = detect();
    const preferred = defaultBrowserOf(browsers, systemDefaultName());
    if (!preferred || preferred.profiles.length < 2) return { choice: DEFAULT_CHOICE, browsers };
    asking ??= (async () => {
      try {
        const answer = await ask(preferred);
        if (!answer) return DEFAULT_CHOICE;
        const choice = normalizeChoice(answer.choice);
        if (answer.remember) writeChoice(choice);
        return choice;
      } finally {
        asking = null;
      }
    })();
    return { choice: await asking, browsers };
  };

  return async function open(url) {
    const { choice, browsers } = await resolveChoice();
    if (choice.browser === "default") return openDefault(url);
    const browser = (browsers ?? detect()).find((entry) => entry.id === choice.browser);
    // The browser or profile went away: the system default, never nothing.
    if (!browser || (browser.profiles.length && !browser.profiles.some((profile) => profile.directory === choice.profileDirectory))) {
      return openDefault(url);
    }
    try {
      const { command, args } = launchFor(browser, choice.profileDirectory, url, platform);
      await launch(command, args);
      return true;
    } catch {
      return openDefault(url);
    }
  };
}

/** Saved choice on disk (userData/browser-choice.json), or null. */
export function readChoiceFile(file) {
  try {
    return normalizeChoice(JSON.parse(fs.readFileSync(file, "utf8")));
  } catch {
    return null;
  }
}

export function writeChoiceFile(file, choice) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(normalizeChoice(choice), null, 2)}\n`, { mode: 0o600 });
}
