// In-app auto-updater (electron-updater). Downloads are user-driven; macOS
// stages the downloaded ZIP immediately and the explicit restart applies it.
// One state object is broadcast on every transition.
//
// Only runs in the packaged, signed+notarized app (mac auto-update requires
// signing). In dev it's a no-op so the browser/dev shell is unaffected.
// electron-updater is vendored (electron/vendor/electron-updater.cjs) because
// the packaged app ships no node_modules.
import { app, clipboard, ipcMain, powerMonitor } from "electron";
import localOriginModule from "./local-origin.cjs";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import {
  HAND_OFF_PACKAGE_TYPES,
  linuxPackageType,
  packageInstallCommand,
  stagedInstallFile,
} from "./package-install-command.mjs";
import { openBlankTerminal } from "./terminal-launch.mjs";
import {
  UPDATE_CHANNELS,
  applyUpdateChannel,
  readAutoUpdate,
  readUpdateChannel,
  writeAutoUpdate,
  writeUpdateChannel,
} from "./update-channel.mjs";
import { createUpdaterCoordinator } from "./updater-coordinator.mjs";
import { createIdleAutoInstall } from "./update-busy-gate.mjs";
import { UNMANAGED, effectiveUpdateChannel, readManagedPreferences, updatePolicy } from "./managed-prefs.mjs";
import { isApprovalCancelled, macUpdatePrivileges, repairBundleOwnership } from "./update-privileges.mjs";

const require = createRequire(import.meta.url);

let autoUpdater = null;
let win = null;
// status: idle | checking | available | downloading | preparing | downloaded | installing | handed-off | error
let state = { status: "idle" };
let updaterCoordinator = null;

function updaterLogger() {
  const directory = app.getPath("logs");
  const file = join(directory, "updater.log");
  const write = (level, values) => {
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const message = values
        .map((value) => (value instanceof Error ? value.stack ?? value.message : String(value)))
        .join(" ");
      appendFileSync(file, `[${new Date().toISOString()}] [${level}] ${message}\n`, { mode: 0o600 });
    } catch {
      // Logging must never make updating unavailable.
    }
  };
  return Object.fromEntries(["debug", "info", "warn", "error"].map((level) => [level, (...values) => write(level, values)]));
}

// A system package is the distro's to install, not ours. Left to
// electron-updater, a .deb update raises a polkit root prompt out of a chat
// app, runs `dpkg -i` (which resolves no dependencies) and replaces
// /opt/OpenMausBot while this very process is still running.
const HAND_OFF_TYPES = new Set(HAND_OFF_PACKAGE_TYPES);

// Do what this app already does for engine installs: put the exact command on
// the clipboard and open a blank terminal to paste it into. The command is
// never executed for the user, so nothing here becomes a process argument.
export function handOffDownloadedPackage(packageType) {
  return async (files) => {
    const target = stagedInstallFile(files);
    const command = packageInstallCommand(packageType, target);
    clipboard.writeText(command);
    return { command, terminalOpened: await openBlankTerminal() };
  };
}

function setState(patch) {
  state = { ...state, ...patch };
  try {
    win?.webContents?.send("update:state", state);
  } catch {
    /* window gone */
  }
  if (patch.status === "downloaded") scheduleAutoInstall();
}

// Automatic updates finish themselves, like Office or Adobe do: once a
// download is ready and nobody has touched the keyboard or mouse for a few
// minutes, Atomic restarts into the new version. An unattended Mac therefore
// updates within a minute of the download; a Mac in use waits for a pause.
// It also waits while a bot turn or routine run is in progress, because the
// restart would end that work (electron/update-busy-gate.mjs). "Restart to
// update" is the person's own decision and never waits.
let idleSeconds = () => powerMonitor.getSystemIdleTime();
let botsBusy = async () => false;
const autoInstall = createIdleAutoInstall({
  ready: () => state.status === "downloaded" && autoUpdateOn() && state.installMode !== "handoff",
  idleSeconds: () => idleSeconds(),
  busy: () => botsBusy(),
  install: () => updaterCoordinator?.install(),
});
const scheduleAutoInstall = () => autoInstall.schedule();

// macOS asks for an administrator password when the person running Atomic
// cannot replace its bundle (a PKG install leaves it owned by root). On an
// idle Mac that dialog waits forever and the update never finishes preparing,
// so an automatic download holds back until the bundle is the person's own
// (electron/update-privileges.mjs). Both are replaced in tests.
let probeUpdatePrivileges = () => macUpdatePrivileges();
let repairUpdatePrivileges = (probe) => repairBundleOwnership({ bundlePath: probe.bundlePath });
let lastPrivileges = { needsAdministrator: false, repairable: false, bundlePath: null };
let repairing = false;
// The one-time ownership repair failed for a reason other than the person
// saying no (macOS App Management can refuse the chown even after the right
// password). One approval cannot fix this install, so the update goes through
// Squirrel's own installer instead, which has its own password prompt.
let repairBlocked = false;

/** Re-read whether macOS would ask for a password, and broadcast it. True
 * when it would. A probe that fails counts as "no": a guess must never stop
 * an update that could have gone through. */
function refreshAdminRequirement() {
  try {
    lastPrivileges = probeUpdatePrivileges() ?? lastPrivileges;
  } catch {
    lastPrivileges = { needsAdministrator: false, repairable: false, bundlePath: null };
  }
  const adminRequired = Boolean(lastPrivileges.needsAdministrator);
  if (!adminRequired) repairBlocked = false;
  const adminRepairable = adminRequired && Boolean(lastPrivileges.repairable) && !repairBlocked;
  if (adminRequired !== Boolean(state.adminRequired) || adminRepairable !== Boolean(state.adminRepairable)) {
    setState({ adminRequired, adminRepairable, adminMessage: undefined });
  }
  return adminRequired;
}

// The updater changes THIS app: only the local server's UI may drive it.
const { localOnly } = localOriginModule;

// The organisation's MDM settings (electron/managed-prefs.mjs), read again
// before anything that could fetch or apply an update. `lastManaged` keeps
// the latest read for the synchronous paths (state, the channel).
let readManagedNow = async () => UNMANAGED;
let lastManaged = UNMANAGED;
async function currentManaged() {
  try {
    lastManaged = (await readManagedNow()) ?? UNMANAGED;
  } catch {
    lastManaged = UNMANAGED;
  }
  return lastManaged;
}

// Stable ("latest") or the internal testers' ring ("beta"); see
// electron/update-channel.mjs. The person's choice is read once, on first
// use; an UpdateChannel in the organisation's MDM profile beats it.
let savedChannel = null;
const channelFile = () => join(app.getPath("userData"), "update-channel.json");
function currentChannel() {
  savedChannel ??= readUpdateChannel(channelFile());
  return effectiveUpdateChannel(savedChannel, lastManaged);
}

// "Install updates automatically": hourly checks download what they find,
// and the download installs the next time Atomic quits. Read once, like the
// channel. A system package (.deb) still downloads, but its install stays the
// person's terminal step.
let savedAutoUpdate = null;
const autoUpdateFile = () => join(app.getPath("userData"), "update-auto.json");
function autoUpdateOn() {
  savedAutoUpdate ??= readAutoUpdate(autoUpdateFile());
  return savedAutoUpdate;
}
// macOS always installs a staged update at quit (see startUpdater); Windows
// and AppImage do when automatic updates are on.
function installOnQuit() {
  if (state.installMode === "handoff") return false;
  return process.platform === "darwin" || autoUpdateOn();
}

/** The update ring this computer follows, as admins say it ("stable" or
 * "beta"); attached to in-app feedback so a report names its ring. */
export function currentUpdateRing() {
  return currentChannel() === "beta" ? "beta" : "stable";
}

/** The version and ring the Updates row shows, before any check runs. The
 * macOS and Windows releases have an internal ring (scripts/release-mac.mjs,
 * scripts/release-win.mjs); Linux packages do not. */
export function channelsAvailableOn(platform) {
  return platform === "darwin" || platform === "win32";
}
function identity() {
  return {
    appVersion: app.getVersion(),
    channel: currentChannel(),
    channelsAvailable: channelsAvailableOn(process.platform),
    autoUpdate: autoUpdateOn(),
  };
}

/** UpdateMode=managed: the MDM installs new versions, so this process stops
 * checking, downloading and installing for good. True when it stopped. */
async function stopIfManaged() {
  const managed = await currentManaged();
  const policy = { ...updatePolicy(managed), channel: currentChannel() };
  if (policy.updatesManaged !== state.updatesManaged || policy.managedChannel !== state.managedChannel || policy.channel !== state.channel) {
    setState(policy);
  }
  if (managed.updateMode !== "managed") {
    if (autoUpdater) applyUpdateChannel(autoUpdater, currentChannel());
    return false;
  }
  updaterCoordinator = null;
  // a build staged before the switch must not install itself at quit
  if (autoUpdater) autoUpdater.autoInstallOnAppQuit = false;
  if (state.status !== "idle") setState({ status: "idle" });
  return true;
}

/** The Early updates switch. Refused while the organisation's profile sets
 * UpdateChannel: its ring wins and Settings shows the row as locked. */
export async function setUpdateChannel(next) {
  if (!UPDATE_CHANNELS.includes(next)) throw new Error(`unknown update channel ${next}`);
  const stopped = await stopIfManaged();
  if (lastManaged.locked?.updateChannel) return state;
  savedChannel = writeUpdateChannel(channelFile(), next);
  if (autoUpdater && !stopped) applyUpdateChannel(autoUpdater, currentChannel());
  setState({ channel: currentChannel() });
  // Look on the new ring right away, unless an update is already in flight
  // (or the organisation's MDM installs updates instead).
  const settled = state.status === "idle" || state.status === "available" || (state.status === "error" && state.retryable !== false);
  if (!stopped && updaterCoordinator && settled) void checkForUpdates(true);
  return state;
}

/** The Install updates automatically switch. Refused (left as is) while the
 * organisation's MDM installs updates. */
export async function setAutoUpdate(next) {
  if (typeof next !== "boolean") throw new Error("autoUpdate must be true or false");
  if (await stopIfManaged()) return state;
  savedAutoUpdate = writeAutoUpdate(autoUpdateFile(), next);
  if (autoUpdater) autoUpdater.autoInstallOnAppQuit = installOnQuit();
  setState({ autoUpdate: savedAutoUpdate });
  if (savedAutoUpdate && state.status === "available" && !refreshAdminRequirement()) void updaterCoordinator?.download();
  if (savedAutoUpdate && state.status === "downloaded") scheduleAutoInstall();
  return state;
}

// A check, then (automatic updates on) the download of whatever it found. An
// install that needs a password holds the download back: the person is asked
// first, in the app, instead of finding a system dialog hours later.
async function checkForUpdates(manual) {
  const coordinator = updaterCoordinator;
  await coordinator?.check(manual);
  if (autoUpdateOn() && state.status === "available" && coordinator === updaterCoordinator && !refreshAdminRequirement()) await coordinator?.download();
}

/** "Allow updates": the person approves, once, that this account may replace
 * the app. macOS shows its own administrator prompt; afterwards updates
 * download, install and restart without anyone present. */
export async function allowAutomaticUpdates() {
  refreshAdminRequirement();
  if (repairing || !lastPrivileges.needsAdministrator || !lastPrivileges.repairable || repairBlocked) return state;
  repairing = true;
  try {
    await repairUpdatePrivileges(lastPrivileges);
  } catch (error) {
    if (isApprovalCancelled(error)) {
      // The person said no: keep the update waiting and say so. Nothing loops.
      setState({ adminMessage: error instanceof Error ? error.message : "Approval was cancelled." });
      return state;
    }
    // Not a refusal, so asking again would fail the same way. Write down what
    // macOS said and fall through to the normal download and install.
    repairBlocked = true;
    autoUpdater?.logger?.error?.(
      `[ownership-repair] failed, falling back to the standard installer: ${error?.detail || (error instanceof Error ? error.message : String(error))}` +
        (error?.exitCode != null ? ` (osascript exit ${error.exitCode})` : "") +
        ` bundle=${lastPrivileges.bundlePath ?? "unknown"}`,
    );
    refreshAdminRequirement();
    setState({ adminMessage: undefined });
    if (state.status === "available") void updaterCoordinator?.download();
    return state;
  } finally {
    repairing = false;
  }
  refreshAdminRequirement();
  setState({ adminMessage: undefined });
  if (state.status === "available") void updaterCoordinator?.download();
  return state;
}

export function registerUpdaterIpc() {
  ipcMain.handle("update:get-state", localOnly("update:get-state", () => ({ ...state, ...identity() })));
  ipcMain.handle("update:set-channel", localOnly("update:set-channel", (_event, next) => setUpdateChannel(next)));
  ipcMain.handle("update:set-auto", localOnly("update:set-auto", (_event, next) => setAutoUpdate(next)));
  ipcMain.handle("update:check", localOnly("update:check", async () => ((await stopIfManaged()) ? undefined : checkForUpdates(true))));
  // The person pressing Download is at the keyboard, so macOS's own password
  // prompt is fine. A bundle one approval can fix is offered that fix first.
  ipcMain.handle("update:download", localOnly("update:download", async () => {
    if (await stopIfManaged()) return undefined;
    if (refreshAdminRequirement() && lastPrivileges.repairable) return allowAutomaticUpdates();
    return updaterCoordinator?.download();
  }));
  ipcMain.handle("update:allow-updates", localOnly("update:allow-updates", async () => ((await stopIfManaged()) ? state : allowAutomaticUpdates())));
  ipcMain.handle("update:install", localOnly("update:install", async () => ((await stopIfManaged()) ? undefined : autoInstall.installNow())));
}

// macOS keeps the process (and updater) alive after its window closes.
// Retarget broadcasts on every window creation without adding more timers
// or event listeners to the process-wide updater.
export function attachUpdaterWindow(mainWindow) {
  win = mainWindow;
}

/** True only when electron-builder baked a `publish` feed into the package. */
export function updateFeedConfigured(resourcesPath = process.resourcesPath) {
  return Boolean(resourcesPath) && existsSync(join(resourcesPath, "app-update.yml"));
}

// beforeInstall: stops the app's own child processes before the restart is
// handed to the installer (see updater-coordinator.mjs).
// readManaged: the organisation's MDM settings, read again before every
// automatic check so a profile that switches updates to managed stops them
// without waiting for a relaunch.
export async function startUpdater({ beforeInstall = null, readManaged = readManagedPreferences, systemIdleSeconds = null, botsBusy: busyCheck = null, privileges = null, repairPrivileges = null } = {}) {
  readManagedNow = readManaged;
  if (privileges) probeUpdatePrivileges = privileges;
  if (repairPrivileges) repairUpdatePrivileges = repairPrivileges;
  repairBlocked = false;
  if (systemIdleSeconds) idleSeconds = systemIdleSeconds;
  if (busyCheck) botsBusy = busyCheck;
  // UpdateMode=managed: the organisation's MDM installs new versions, so
  // this app never checks for, downloads or installs one itself.
  const stopped = await stopIfManaged();
  setState(identity());
  if (stopped) return;
  // dev / unsigned builds can't auto-update — leave the banner dormant. A
  // package built without a `publish` feed (Atomic, until a private feed is
  // configured) has no app-update.yml and must never check anywhere.
  if (!app.isPackaged || !updateFeedConfigured()) {
    updaterCoordinator = null;
    setState({ status: "idle" });
    return;
  }
  try {
    ({ autoUpdater } = require("./vendor/electron-updater.cjs"));
  } catch {
    updaterCoordinator = null;
    setState({ status: "error", message: "updater unavailable" });
    return;
  }
  autoUpdater.autoDownload = false; // button-driven download
  applyUpdateChannel(autoUpdater, currentChannel()); // lastManaged was just read
  autoUpdater.logger = updaterLogger();

  // Broadcast the install flavour before the first check so the banner never
  // offers a restart it cannot deliver.
  const packageType = linuxPackageType({ readMarker: (file) => (existsSync(file) ? readFileSync(file, "utf8") : null) });
  const handOff = HAND_OFF_TYPES.has(packageType);
  setState({ installMode: handOff ? "handoff" : "restart" });
  refreshAdminRequirement();
  // Squirrel.Mac has a second, native staging pass after the ZIP download.
  // Start it immediately so "Restart to update" never has to begin that slow
  // pass and wait indefinitely. Windows installs at quit only when automatic
  // updates are on; otherwise it keeps the explicit installer click.
  autoUpdater.autoInstallOnAppQuit = installOnQuit();
  updaterCoordinator = createUpdaterCoordinator(autoUpdater, setState, {
    handOffInstall: handOff ? handOffDownloadedPackage(packageType) : null,
    nativeStaging: process.platform === "darwin",
    beforeInstall: handOff ? null : beforeInstall,
  });

  // first check ~15s after launch (let the app settle), then hourly — both
  // silent on failure, hence the arrow: a bare `check` would receive the
  // timer's argument as `manual` and start reporting errors again.
  const scheduledCheck = async () => {
    if (!(await stopIfManaged())) void checkForUpdates(false);
  };
  setTimeout(scheduledCheck, 15_000).unref?.();
  setInterval(scheduledCheck, 60 * 60 * 1000).unref?.();
}
