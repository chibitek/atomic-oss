// Renderer bridge. contextIsolation stays on; the renderer only ever sees
// this narrow surface (window.ogb), never Node or ipcRenderer itself.
const { contextBridge, ipcRenderer, webUtils } = require("electron");

// Sandboxed preloads receive Electron's restricted `require`, which cannot
// load sibling CommonJS files. Keep this tiny predicate inline here; main's
const desktopRemoteClient = process.argv.includes("--openmausbot-remote-client");

let pendingPackageInstallUrl = null;
const packageInstallListeners = new Set();
ipcRenderer.on("package:install", (_event, url) => {
  if (typeof url !== "string") return;
  pendingPackageInstallUrl = url;
  for (const listener of packageInstallListeners) listener(url);
});

let pendingTeamRoomJoin = null;
const teamRoomJoinListeners = new Set();
ipcRenderer.on("team-rooms:join", (_event, link) => {
  if (typeof link !== "string") return;
  pendingTeamRoomJoin = link;
  for (const listener of teamRoomJoinListeners) listener(link);
});

// Main can finish loading the document before React subscribes. Retain only
// the fixed Organisation action, never a destination supplied by a renderer.
let pendingAppSettings = null;
const appSettingsListeners = new Set();
ipcRenderer.on("app:open-settings", (_event, section) => {
  const fixedSection = section === "organization" || section === "clipboard" ? section : undefined;
  if (fixedSection && !appSettingsListeners.size) pendingAppSettings = fixedSection;
  if (!appSettingsListeners.size) return;
  pendingAppSettings = null;
  for (const listener of appSettingsListeners) listener(fixedSection);
});

// Help > Send Feedback / Report a Bug. Main sends only "bug" or "idea".
const feedbackListeners = new Set();
ipcRenderer.on("app:open-feedback", (_event, kind) => {
  const fixedKind = kind === "bug" ? "bug" : "idea";
  for (const listener of feedbackListeners) listener(fixedKind);
});

// The bridge is built once, then exposed in full only to the local server's
// UI. A remote server's page (Server menu) gets the safe subset: nothing that
// captures this screen, touches this computer's files or logins, or runs
// helpers here. Main enforces the same rule on the sensitive channels.
const localOrigin = process.argv.find((arg) => arg.startsWith("--omb-local-origin="))?.slice("--omb-local-origin=".length) ?? null;
const isLocalPage = !localOrigin || location.origin === localOrigin;
const REMOTE_SAFE = new Set(["platform", "getCapabilities", "onCapabilitiesChanged", "applySkin", "setUnreadCount", "permStatus", "workspaces"]);

// Sandboxed preload cannot import TS or sibling modules. Keep this list in
// parity with shared/workspace-backup-client.ts (covered by the preload test).
// Only main can request a fresh snapshot; there is no renderer-callable method.
const COMPANY_BACKUP_CLIENT_KEYS = [
  "omb-drafts", "omb-draft-attachments", "omb-draft-send-ids", "omb-draft-channel-modes",
  "omb-skin", "omb-show-threads", "openmausbot.sidebarDensity",
  "openmausbot.sidebarCollapsedSections.v1", "openmausbot.sidebarSectionOrder.v1",
  "openmausbot.remote-voice.v1",
];
if (isLocalPage && !desktopRemoteClient && process.argv.includes("--omb-company-desktop=1")) {
  ipcRenderer.on("company-backups:collect-client-state", (_event, request) => {
    if (!request || typeof request.requestId !== "string" || !/^[a-f0-9-]{36}$/.test(request.requestId)) return;
    try {
      // Check the origin again; a later navigation must not export remote data.
      if (!localOrigin || location.origin !== localOrigin) throw new Error("Not the local workspace");
      const clientState = {};
      for (const key of COMPANY_BACKUP_CLIENT_KEYS) {
        const value = localStorage.getItem(key);
        if (value !== null) clientState[key] = value;
      }
      if (new TextEncoder().encode(JSON.stringify(clientState)).byteLength > 2 * 1024 ** 2) throw new Error("Browser state too large");
      ipcRenderer.send("company-backups:client-state", { requestId: request.requestId, clientState });
    } catch {
      ipcRenderer.send("company-backups:client-state", { requestId: request.requestId, unavailable: true });
    }
  });
}

const bridge = {
  /** Host platform ("darwin" | "win32" | "linux") — for platform-aware UI. */
  platform: process.platform,
  // Safe even on a cloud page: the user chooses in a native menu owned by
  // Electron. No direct switching, saved-list reads, host files or secrets.
  workspaces: {
    state: () => ipcRenderer.invoke("workspaces:state"),
    menu: () => ipcRenderer.invoke("workspaces:menu"),
  },
  getCapabilities: () => ipcRenderer.invoke("desktop:capabilities"),
  onCapabilitiesChanged: (cb) => {
    const handler = (_event, capabilities) => cb(capabilities);
    ipcRenderer.on("desktop:capabilities-changed", handler);
    return () => ipcRenderer.removeListener("desktop:capabilities-changed", handler);
  },
  /** Pair this desktop app to another OpenMausBot host. The bearer remains in
   * the main process and is never returned over this bridge. */
  remoteClient: {
    active: desktopRemoteClient,
    state: () => ipcRenderer.invoke("desktop-remote:state"),
    pair: (endpoint, code) => ipcRenderer.invoke("desktop-remote:pair", endpoint, code),
    disconnect: () => ipcRenderer.invoke("desktop-remote:disconnect"),
  },
  /** The companion sidecar: the one part of this app that listens off the
   * machine, so it runs as its own process and is off until switched on.
   * Every call answers with the whole state, so the panel never has to
   * stitch two round-trips together. */
  companion: {
    state: () => ipcRenderer.invoke("companion:state"),
    start: () => ipcRenderer.invoke("companion:start"),
    stop: () => ipcRenderer.invoke("companion:stop"),
    keepAwake: (enabled) => ipcRenderer.invoke("companion:keep-awake", enabled),
    refreshTailscale: () => ipcRenderer.invoke("companion:refresh-tailscale"),
    pairing: (open, expectedToken) => ipcRenderer.invoke("companion:pairing", open, expectedToken),
    cloudDesktop: (deviceId, allowed) => ipcRenderer.invoke("companion:cloud-desktop", deviceId, allowed),
    terminal: (deviceId, allowed) => ipcRenderer.invoke("companion:terminal", deviceId, allowed),
    revoke: (deviceId) => ipcRenderer.invoke("companion:revoke", deviceId),
  },
  /** Keep this computer awake for scheduled routines. The hold itself lives
   * in the main process; the page reads its state and flips the toggle. */
  routines: {
    wakeState: () => ipcRenderer.invoke("routines:wake-state"),
    keepAwake: (enabled) => ipcRenderer.invoke("routines:keep-awake", enabled),
  },
  /** Local models: ask Ollama to use less memory for long chats (macOS). The
   * launchctl calls live in the main process; the page reads and flips it. */
  ollamaMemory: {
    state: () => ipcRenderer.invoke("ollama-memory:state"),
    set: (enabled) => ipcRenderer.invoke("ollama-memory:set", enabled),
  },
  /** Optional account-backed HTTPS access for Companion. Secrets stay in the
   * main process; the renderer sees only status and narrow user actions. */
  companionAccount: {
    state: () => ipcRenderer.invoke("companion-account:state"),
    requestCode: (email) => ipcRenderer.invoke("companion-account:request-code", email),
    verifyCode: (email, code) => ipcRenderer.invoke("companion-account:verify-code", email, code),
    retry: () => ipcRenderer.invoke("companion-account:retry"),
    signOut: () => ipcRenderer.invoke("companion-account:sign-out"),
  },
  /** Sign in with Chibitek. The tokens stay in the main process; the page
   * sees only the status, the name and the company. */
  stiki: {
    state: () => ipcRenderer.invoke("stiki:state"),
    signIn: (provider) => ipcRenderer.invoke("stiki:sign-in", provider),
    cancel: () => ipcRenderer.invoke("stiki:cancel"),
    signOut: () => ipcRenderer.invoke("stiki:sign-out"),
    onState: (cb) => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("stiki:state-changed", handler);
      return () => ipcRenderer.removeListener("stiki:state-changed", handler);
    },
  },
  /** Full/Custom and transitions out of Custom are deliberately unavailable
   * through the loopback API. The local renderer applies those changes over
   * the embedded server's private utilityProcess port. */
  approvals: {
    setMode: (botId, mode, options) => ipcRenderer.invoke("approvals:set-trusted-mode", botId, mode, options),
    /** Workspace-wide GOD MODE; turning it on exists only on this bridge. */
    setGodMode: (enabled) => ipcRenderer.invoke("approvals:set-god-mode", enabled),
    /** Settings > Permissions changes that let bots do more without asking. */
    setPermissions: (settings) => ipcRenderer.invoke("approvals:set-permissions", settings),
  },
  /** Atomic Live (docs/atomic-live.md): the HUD pill, pointing overlay, Esc kill
   * switch and input guard live in electron/atomic-live-controller.mjs. */
  atomicLive: {
    show: (payload) => ipcRenderer.invoke("atomic-live:show", payload),
    hide: () => ipcRenderer.invoke("atomic-live:hide"),
    status: (status) => ipcRenderer.invoke("atomic-live:status", status),
    point: (point) => ipcRenderer.invoke("atomic-live:point", point),
    botActed: () => ipcRenderer.invoke("atomic-live:bot-acted"),
    screen: () => ipcRenderer.invoke("atomic-live:screen"),
    mic: (view) => ipcRenderer.invoke("atomic-live:mic", view),
    onEvent: (cb) => {
      const handler = (_event, value) => cb(value);
      ipcRenderer.on("atomic-live:event", handler);
      return () => ipcRenderer.removeListener("atomic-live:event", handler);
    },
  },
  localControl: {
    status: () => ipcRenderer.invoke("cua:linux-status"),
    enable: () => ipcRenderer.invoke("cua:linux-enable"),
    disable: () => ipcRenderer.invoke("cua:linux-disable"),
    retry: () => ipcRenderer.invoke("cua:linux-retry"),
    setExistingProfileAuth: (authorized) => ipcRenderer.invoke("cua:set-existing-profile-auth", Boolean(authorized)),
  },
  /** Arms exactly one display-media request from the current renderer frame. */
  beginScreenPreviewIntent: () => ipcRenderer.sendSync("screen:preview-intent"),
  /** One frame of this computer's screen as a data: URL when supported. */
  screenFrame: () => ipcRenderer.invoke("screen:frame"),
  /** Physical USB Android devices. Network ADB is deliberately excluded. */
  androidDevice: {
    status: () => ipcRenderer.invoke("android-device:status"),
    frame: (serial) => ipcRenderer.invoke("android-device:frame", serial),
    input: (serial, payload) =>
      ipcRenderer.invoke("android-device:input", serial, payload).then(() => undefined),
  },
  /** System-wide dictation in any app (Settings > Dictation, macOS). The
   * helper, its socket and the server call all stay in the main process. */
  dictation: {
    state: () => ipcRenderer.invoke("dictation:state"),
    set: (patch, options) => ipcRenderer.invoke("dictation:set", patch, options),
    requestPermission: (kind) => ipcRenderer.invoke("dictation:request-permission", kind),
    openPrivacySettings: (kind) => ipcRenderer.invoke("dictation:open-privacy", kind),
    downloadEngine: (engine) => ipcRenderer.invoke("dictation:download-engine", engine),
    setStrings: (strings) => ipcRenderer.invoke("dictation:set-strings", strings),
    onState: (cb) => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("dictation:state", handler);
      return () => ipcRenderer.removeListener("dictation:state", handler);
    },
  },
  /** Show and tell (electron/show-and-tell.mjs). A capture is answered with taken(). */
  pointAndAsk: {
    state: () => ipcRenderer.invoke("point:state"),
    set: (patch) => ipcRenderer.invoke("point:set", patch),
    requestPermission: (kind) => ipcRenderer.invoke("point:permission", kind),
    setContext: (context) => ipcRenderer.invoke("point:context", context),
    refresh: () => ipcRenderer.invoke("point:refresh"),
    taken: (id, taken) => ipcRenderer.invoke("point:taken", id, taken),
    opened: () => ipcRenderer.invoke("point:opened"),
    onEvent: (cb) => {
      const handler = (_event, value) => cb(value);
      ipcRenderer.on("point:event", handler);
      return () => ipcRenderer.removeListener("point:event", handler);
    },
  },
  speechStart: (options) => ipcRenderer.invoke("speech:start", options),
  speechStop: () => ipcRenderer.invoke("speech:stop"),
  speechFinish: () => ipcRenderer.invoke("speech:finish"),
  onSpeechTranscript: (cb) => {
    const handler = (_event, line) => cb(line);
    ipcRenderer.on("speech:transcript", handler);
    return () => ipcRenderer.removeListener("speech:transcript", handler);
  },
  onSpeechEnd: (cb) => {
    const handler = (_event, info) => cb(info);
    ipcRenderer.on("speech:end", handler);
    return () => ipcRenderer.removeListener("speech:end", handler);
  },
  /** The app menu's Preferences… item; local shell only (the remote-safe
   * subset never sees it). */
  clipboardSettings: { get: () => ipcRenderer.invoke("clipboard:settings"), save: next => ipcRenderer.invoke("clipboard:save-settings", next) },
  onOpenAppSettings: (cb) => {
    appSettingsListeners.add(cb);
    queueMicrotask(() => {
      if (!pendingAppSettings || !appSettingsListeners.size) return;
      const section = pendingAppSettings; pendingAppSettings = null;
      for (const listener of appSettingsListeners) listener(section);
    });
    return () => appSettingsListeners.delete(cb);
  },
  /** View menu zoom: main forwards the menu's "in" | "out" | "reset"; the
   * renderer picks the scope and setApp applies the app-wide page zoom. */
  zoom: {
    setApp: (factor) => ipcRenderer.send("app:set-zoom", factor),
    onMenu: (cb) => {
      const handler = (_event, direction) => cb(direction === "in" || direction === "out" ? direction : "reset");
      ipcRenderer.on("app:zoom", handler);
      return () => ipcRenderer.removeListener("app:zoom", handler);
    },
  },
  /** Absolute path of a dropped File — Electron 32 removed File.path, and
   * only the preload can ask. "" when the drag carried no file on disk. */
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
  /** {mic, screen, accessibility} TCC status strings. screen is cached per
   * process by macOS: "granted" is reliable, anything else may be a grant
   * that takes effect only after Atomic restarts. */
  permStatus: () => ipcRenderer.invoke("perm:status"),
  /** Asks macOS for Screen Recording (its prompt, and Atomic listed in
   * System Settings); resolves to the status afterwards. */
  permRequestScreen: () => ipcRenderer.invoke("perm:request-screen"),
  /** Asks macOS for Accessibility (its prompt, and Atomic listed in System
   * Settings); resolves true when already granted. */
  permRequestAccessibility: () => ipcRenderer.invoke("perm:request-accessibility"),
  /** Triggers the macOS microphone prompt; resolves true when granted. */
  permRequestMic: () => ipcRenderer.invoke("perm:request-mic"),
  /** Opens System Settings on the given privacy pane: mic|screen|speech. */
  permOpenSettings: (pane) => ipcRenderer.invoke("perm:open-settings", pane),
  /** Relaunch the local macOS app after a permission grant. */
  relaunch: () => ipcRenderer.invoke("desktop:relaunch"),

  /** Copies an engine install command and opens a blank terminal. Resolves
   * false if no terminal could be launched; the clipboard still has it. */
  openInstallTerminal: (command) => ipcRenderer.invoke("engine:open-terminal", command),
  /** Open a web link in the browser profile the person chose (or the
   * default browser). Unlike renderer window.open, this remains reliable
   * after an asynchronous API request. */
  openExternal: (url) => ipcRenderer.invoke("desktop:open-external", url),
  /** Browsers and profiles on this computer, and the saved choice for
   * opening links (Settings > General). */
  browserChoices: () => ipcRenderer.invoke("browser:choices"),
  /** Save where links open: {browser:"default"} or a browser profile. */
  setBrowserChoice: (choice) => ipcRenderer.invoke("browser:set-choice", choice),
  /** The organisation's setup defaults from its MDM profile (GoogleSignIn,
   * GoogleDomain); nulls on an unmanaged Mac. */
  managedSetup: () => ipcRenderer.invoke("setup:managed"),
  /** Quit Atomic (the setup wizard's required company sign-in offers it). */
  quitApp: () => ipcRenderer.invoke("app:quit"),
  /** Tell the window which skin the page wears, so the native chrome the
   * renderer cannot paint (the Windows caption-button overlay) matches. */
  applySkin: (skin) => ipcRenderer.invoke("desktop:skin", skin),
  /** The renderer-drawn Windows caption buttons: minimize / restore /
   * maximize / close, plus live maximize state so the glyph can flip. */
  windowControls: {
    minimize: () => ipcRenderer.invoke("window:minimize"),
    toggleMaximize: () => ipcRenderer.invoke("window:toggle-maximize"),
    close: () => ipcRenderer.invoke("window:close"),
    state: () => ipcRenderer.invoke("window:state"),
    onMaximizedChanged: (cb) => {
      const handler = (_event, maximized) => cb(maximized);
      ipcRenderer.on("window:maximized-changed", handler);
      return () => ipcRenderer.removeListener("window:maximized-changed", handler);
    },
  },
  /** A reviewed BotMRR package opened through chibi://install. */
  onPackageInstall: (cb) => {
    packageInstallListeners.add(cb);
    if (pendingPackageInstallUrl) cb(pendingPackageInstallUrl);
    return () => packageInstallListeners.delete(cb);
  },
  /** A Team Room invite opened through chibi://join/<token>. */
  onTeamRoomJoin: (cb) => {
    teamRoomJoinListeners.add(cb);
    if (pendingTeamRoomJoin) {
      cb(pendingTeamRoomJoin);
      pendingTeamRoomJoin = null;
    }
    return () => teamRoomJoinListeners.delete(cb);
  },
  /** Mirrors durable unread state into the native Dock/taskbar badge. */
  setUnreadCount: (count) => ipcRenderer.send("desktop:unread-count", count),
  /** Live VNC/noVNC in a sandboxed window owned by the app window. */
  desktopViewer: {
    open: (url, title, contextId) => ipcRenderer.invoke("desktop-viewer:open", url, title, contextId),
    close: (contextId) => ipcRenderer.invoke("desktop-viewer:close", contextId),
    currentState: () => ipcRenderer.invoke("desktop-viewer:state-now"),
    onState: (cb) => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("desktop-viewer:state", handler);
      return () => ipcRenderer.removeListener("desktop-viewer:state", handler);
    },
  },
  /** Two sandboxed Local VM viewers embedded in the owning app window. */
  desktopWorkspace: {
    open: (input) => ipcRenderer.invoke("desktop-workspace:open", input),
    layout: (items) => ipcRenderer.invoke("desktop-workspace:layout", items),
    setInteractive: (contextId) => ipcRenderer.invoke("desktop-workspace:set-interactive", contextId),
    close: (contextId) => ipcRenderer.invoke("desktop-workspace:close", contextId),
    onState: (cb) => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("desktop-workspace:state", handler);
      return () => ipcRenderer.removeListener("desktop-workspace:state", handler);
    },
  },
  /** Native folder picker for a bot's working folder; null when cancelled. */
  pickFolder: (current) => ipcRenderer.invoke("desktop:pick-folder", current),
  /** Native folder picker for an import backup (Grok Bot); null when cancelled. */
  pickImportFolder: () => ipcRenderer.invoke("desktop:pick-import-folder"),
  /** Writes the redacted diagnostics report to a user-chosen file; resolves
   * the path, or null when the save dialog was cancelled. */
  exportDiagnostics: () => ipcRenderer.invoke("desktop:export-diagnostics"),
  /** In-app feedback to Chibitek. captureFeedbackScreenshot resolves a PNG
   * data URL of this window (or null); submitFeedback posts the report and
   * resolves { id } or rejects with a sentence to show. */
  captureFeedbackScreenshot: () => ipcRenderer.invoke("desktop:capture-feedback-screenshot"),
  submitFeedback: (input) =>
    ipcRenderer.invoke("desktop:submit-feedback", input).catch((error) => {
      const message = String(error?.message ?? error);
      throw new Error(message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, ""));
    }),
  /** Help menu: open the feedback form ("bug" or "idea"). */
  onOpenFeedback: (cb) => {
    feedbackListeners.add(cb);
    return () => feedbackListeners.delete(cb);
  },
  /** Watch-Along: grab the player rectangle (page pixels) from this window.
   * Resolves { dataUrl, width, height } as a JPEG with a 768 px long edge,
   * or null when the window gave an empty image. */
  watchCaptureFrame: (rect) => ipcRenderer.invoke("watch:captureFrame", rect),
  /** Watch-Along on-device speech: whether this computer can hear the
   * player ("ok", or "platform", "os-too-old", "intel", "not-built"). */
  watchAudioSupport: () => ipcRenderer.invoke("watch:audioSupport"),
  /** Start hearing the player through Atomic Dictation (app audio only,
   * never the microphone). Resolves "ok" or why not; events arrive through
   * onWatchAudio: { type: "started", engine } | { type: "heard" } |
   * { type: "segment", text, startWallMs, endWallMs } | { type: "end", reason }. */
  watchAudioStart: (options) => ipcRenderer.invoke("watch:audioStart", options),
  watchAudioStop: () => ipcRenderer.invoke("watch:audioStop"),
  onWatchAudio: (cb) => {
    const handler = (_event, message) => cb(message);
    ipcRenderer.on("watch:audio", handler);
    return () => ipcRenderer.removeListener("watch:audio", handler);
  },
  /** System Settings > Privacy & Security > Screen & System Audio Recording. */
  watchAudioOpenPrivacy: () => ipcRenderer.invoke("watch:audioOpenPrivacy"),
  /** Ask where to save a bot-created file (inside ~/.openmausbot), copy it
   * there and reveal it. Returns the chosen path, or null if the user
   * cancelled the dialog. The chat bubble shows the
   * rejection text verbatim, so strip the "Error invoking remote method"
   * wrapper ipcRenderer adds around a main-process throw. */
  saveFile: (filePath) =>
    ipcRenderer.invoke("desktop:save-file", filePath).catch((error) => {
      const message = String(error?.message ?? error);
      throw new Error(message.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, ""));
    }),
  /** Store a provider credential with OS-backed encryption. */
  setCredential: (name, value) => ipcRenderer.invoke("credential:set", name, value),
  /** Store an added provider account's key with OS-backed encryption ("" removes it). */
  setInstanceKey: (instanceId, value) => ipcRenderer.invoke("instance-key:set", instanceId, value),

  /** In-app auto-update. State object:
   *  { status: "idle"|"checking"|"available"|"downloading"|"downloaded"|"error",
   *    version?, percent?, message? }. onState fires immediately with the
   *    current state, then on every transition. Dormant in dev (no bridge). */
  updater: {
    check: () => ipcRenderer.invoke("update:check"),
    download: () => ipcRenderer.invoke("update:download"),
    install: () => ipcRenderer.invoke("update:install"),
    /** One-time approval so this account may replace the app (a PKG install
     * leaves it owned by root and macOS would ask for a password mid-update) */
    allowUpdates: () => ipcRenderer.invoke("update:allow-updates"),
    /** "latest" (stable) or "beta" (Early updates, internal testers) */
    setChannel: (channel) => ipcRenderer.invoke("update:set-channel", channel),
    setAutoUpdate: (on) => ipcRenderer.invoke("update:set-auto", on),
    onState: (cb) => {
      ipcRenderer
        .invoke("update:get-state")
        .then((s) => cb(s))
        .catch(() => {});
      const handler = (_event, s) => cb(s);
      ipcRenderer.on("update:state", handler);
      return () => ipcRenderer.removeListener("update:state", handler);
    },
  },

  /** Saved servers and the active one (Server menu). Switching, adding and
   * forgetting are local-only: a remote page may read the list but not change
   * where this window goes. */
  environments: {
    state: () => ipcRenderer.invoke("environments:state"),
    switch: (id) => ipcRenderer.invoke("environments:switch", id),
    useCompanion: () => ipcRenderer.invoke("environments:use-companion"),
    addFromLink: (link, name) => ipcRenderer.invoke("environments:add-from-link", link, name),
    forget: (id) => ipcRenderer.invoke("environments:forget", id),
    onOpenSettings: (cb) => {
      const handler = (_event, computerId) => cb(computerId);
      ipcRenderer.on("workspaces:open-settings", handler);
      return () => ipcRenderer.removeListener("workspaces:open-settings", handler);
    },
  },
  organization: process.argv.includes("--omb-company-desktop=1") ? {
    settingsOpened: () => ipcRenderer.invoke("organization:settings-opened"),
    state: () => ipcRenderer.invoke("organization:state"),
    begin: input => ipcRenderer.invoke("organization:begin", input),
    reopen: () => ipcRenderer.invoke("organization:reopen"),
    cancelEnrollment: () => ipcRenderer.invoke("organization:cancel"),
    refresh: () => ipcRenderer.invoke("organization:refresh"),
    disconnect: () => ipcRenderer.invoke("organization:disconnect"),
    onState: cb => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("organization:state-changed", handler);
      return () => ipcRenderer.removeListener("organization:state-changed", handler);
    },
  } : undefined,
  companyBackups: process.argv.includes("--omb-company-desktop=1") ? {
    state: () => ipcRenderer.invoke("company-backups:state"),
    list: () => ipcRenderer.invoke("company-backups:list"),
    create: input => ipcRenderer.invoke("company-backups:create", input),
    configureSchedule: input => ipcRenderer.invoke("company-backups:configure-schedule", input),
    prepareRestore: input => ipcRenderer.invoke("company-backups:preview", input),
    restore: input => ipcRenderer.invoke("company-backups:restore", input),
    delete: input => ipcRenderer.invoke("company-backups:delete", input),
    cancel: () => ipcRenderer.invoke("company-backups:cancel"),
    onState: cb => {
      const handler = (_event, state) => cb(state);
      ipcRenderer.on("company-backups:state-changed", handler);
      return () => ipcRenderer.removeListener("company-backups:state-changed", handler);
    },
  } : undefined,
  computerSharing: {
    state: id => ipcRenderer.invoke("sharing:state", id),
    chooseFolder: () => ipcRenderer.invoke("sharing:folder"),
    save: (id, grant) => ipcRenderer.invoke("sharing:save", id, grant),
    revoke: id => ipcRenderer.invoke("sharing:revoke", id),
  },
};

contextBridge.exposeInMainWorld(
  "ogb",
  isLocalPage ? bridge : Object.fromEntries(Object.entries(bridge).filter(([key]) => REMOTE_SAFE.has(key))),
);
