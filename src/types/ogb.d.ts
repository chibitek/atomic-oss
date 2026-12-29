// The narrow bridge the Electron preload exposes. Absent in the browser.

declare global {
  type CompanyBackupEntry = Omit<import("../../electron/company-backups.mjs").CompanyBackupMetadata, "status"> & { status: "creating" | "uploading" | "completing" | "ready" | "cleanup" };
  interface CompanyBackupScheduleState {
    enabled: boolean;
    status: "off" | "waiting" | "running" | "paused" | "error";
    nextBackupAt?: number;
    lastAttemptAt?: number;
    lastBackupAt?: number;
    message?: string;
  }
  interface CompanyBackupState {
    busy: boolean;
    pendingRestore?: boolean;
    kind?: "backup" | "restore";
    progress?: import("../../electron/company-backups.mjs").CompanyBackupProgress;
    message?: string;
    lastBackupAt?: number;
    schedule?: CompanyBackupScheduleState;
  }
/** The package.json version, inlined by Vite's define at build time. */
const __APP_VERSION__: string;

  /** Where Atomic opens web links (electron/browser-choice.mjs). */
  type BrowserChoice = { browser: "default" } | { browser: "chrome" | "edge" | "brave"; profileDirectory: string; profileName?: string };
  interface BrowserWithProfiles {
    id: "chrome" | "edge" | "brave";
    name: string;
    profiles: Array<{ directory: string; name: string; email?: string }>;
  }
  /** "ok", or why this computer cannot hear the Watch-Along player. */
  type WatchAudioSupport = "ok" | "platform" | "os-too-old" | "intel" | "not-built";
  type WatchAudioMessage =
    | { type: "started"; engine: "apple" | "parakeet" | "unknown" }
    | { type: "heard" }
    | { type: "segment"; text: string; startWallMs: number; endWallMs: number }
    | { type: "end"; reason: string };

  type DesktopSharedFolder = import("../../electron/computer-sharing.mjs").SharedFolder;
  type DesktopComputerSharing = import("../../electron/computer-sharing.mjs").SharingState;

  type DesktopCapabilities = {
    host: {
      platform: "darwin" | "linux" | "win32" | "other";
      /** The user's home folder, for showing paths as ~/… */
      homeDir?: string;
      label: string;
      session: "x11" | "wayland" | "headless" | "unknown";
      packaged: boolean;
    };
    windowChrome: "mac-inset" | "win-caption" | "native";
    screenPreview: {
      available: boolean;
      interaction: "direct" | "portal-picker" | "none";
      reasonCode?: string;
    };
    dictation: {
      available: boolean;
      engine: "apple-speech" | "none";
      onDevice: boolean;
      reasonCode?: string;
    };
    localComputer: {
      available: boolean;
      support: "supported" | "limited" | "unsupported";
      enabled: boolean;
      status: "disabled" | "checking" | "starting" | "ready" | "error" | "stopped" | "unavailable";
      reasonCode?: string;
      message?: string;
      driverPath?: string;
      driverVersion?: string;
      driverSource?: "bundled" | "environment" | "user-local" | "path";
      session?: "x11" | "wayland" | "headless" | "unknown";
      compositor?: "gnome-mutter";
    };
  };

  interface DesktopWorkspaceBounds {
    x: number;
    y: number;
    width: number;
    height: number;
  }

  interface BrowserSurfaceState {
    botId: string;
    open: boolean;
    url: string;
    title: string;
    loading: boolean;
    canGoBack: boolean;
    canGoForward?: boolean;
    visible: boolean;
    partition?: string | null;
    profile?: string | null;
    mode?: "compact" | "expanded" | null;
    code?: "renderer-gone" | "profile-deleted" | "evicted";
  }

  interface DesktopWorkspaceState {
    contextId: string;
    open: boolean;
    status: "opening" | "ready" | "error" | "closed";
    interactive: boolean;
    code?: "load-failed" | "renderer-gone";
  }

  /** Whether the desktop is holding this computer awake for routines. */
  /** electron/ollama-memory.mjs: Ollama's compressed-cache settings in the
   * macOS user environment. */
  interface DesktopOllamaMemory {
    /** macOS only; false elsewhere */
    supported: boolean;
    /** the toggle */
    enabled: boolean;
    /** both settings are in place with our values */
    applied: boolean;
    /** a value the person set themselves differs from ours; left alone */
    custom: boolean;
    values: Partial<Record<"OLLAMA_FLASH_ATTENTION" | "OLLAMA_KV_CACHE_TYPE", string | null>>;
  }
  /** electron/dictation.mjs: system-wide dictation (Settings > Dictation). */
  type DictationPermission = "granted" | "denied" | "not-determined";
  interface DesktopDictationSettings {
    enabled: boolean;
    trigger: "chord" | "rightOption";
    /** "Mod+D" style tokens (src/lib/system-dictation.ts); default Mod+D, Command+D */
    shortcut: string;
    /** true once the person picked the shortcut themselves */
    shortcutChosen?: boolean;
    engine: "auto" | "apple" | "parakeet";
    autoCorrect: boolean;
    /** opt-in: auto-correct may use the person's AI subscriptions (never in HIPAA mode) */
    useSubscriptions: boolean;
    disabledApps: string[];
    recentApps: Array<{ bundleId: string; name: string }>;
    vocabulary: string[];
  }
  interface DesktopDictationState {
    /** which main process answered: macOS helper app or Windows (electron/dictation-win.mjs); older mains omit it (macOS) */
    platform?: "darwin" | "win32" | string;
    /** ok, or why this computer cannot run it */
    support: "ok" | "platform" | "os-too-old" | "intel" | "not-built";
    settings: DesktopDictationSettings | null;
    /** apps whose own menu shortcut the system-wide chord takes over (electron/dictation-settings.mjs knownConflicts) */
    conflicts?: Array<{ bundleId: string; name: string; action: "bookmark" | "duplicate" | "fillDown" | "font" | "delete" | "nextMatch" | "endOfInput" }>;
    connected: boolean;
    helperVersion?: string | null;
    status: null | {
      phase?: "idle" | "recording" | "finishing";
      permissions: Partial<Record<"microphone" | "accessibility" | "inputMonitoring", DictationPermission>>;
      engine: {
        apple?: { supported: boolean; installed: boolean };
        parakeet?: { supported: boolean; installed: boolean; failed?: boolean };
        /** Windows: System.Speech recognizers installed on this PC */
        windows?: { supported: boolean; installed: boolean; languages?: string[] };
        active?: "apple" | "parakeet" | "windows";
        needsDownload?: "apple" | "parakeet";
        unsupported?: boolean;
        downloading?: { engine: "apple" | "parakeet"; fraction: number };
      };
      /** passThrough: let go while an app with dictation off is in front */
      hotkey: { registered?: boolean; error?: string; passThrough?: boolean };
    };
    lastError: null | { code: string; at: number };
    hipaa: null | { enabled: boolean; source: string | null; locked: boolean };
  }
  interface DesktopRoutineWake {
    /** the toggle */
    keepAwake: boolean;
    /** a power assertion is held right now */
    hold: boolean;
    /** "due" | "running" while held; "off" | "battery" | "idle" | "stopped" otherwise */
    reason: string;
    /** the due routine's time, when the hold is for a due routine */
    at: number | null;
    onBattery: boolean;
  }
  interface DesktopRemoteClientState {
    active: boolean;
    endpoint?: string;
    serverName?: string;
    deviceId?: string;
  }

  interface Window {
    ogb?: {
      platform: NodeJS.Platform;
      organization?: import("../../electron/managed-desktop.mjs").ManagedDesktopBridge;
      companyBackups?: {
        state(): Promise<CompanyBackupState>;
        list(): Promise<{ backups: CompanyBackupEntry[]; usedBytes: number; limits: { ownerQuotaBytes: number; retainedSnapshots: number } }>;
        create(input: { clientState: import("../../shared/workspace-backup").WorkspaceBackupClientState }): Promise<CompanyBackupEntry>;
        configureSchedule?(input: { enabled: false } | { enabled: true; confirmation: "BACK UP THIS WORKSPACE DAILY" }): Promise<CompanyBackupState>;
        prepareRestore(input: { id: string; password?: string }): Promise<{ id: string; summary: import("../../shared/workspace-backup").WorkspaceBackupSummary }>;
        restore(input: { id: string; confirmation: "REPLACE" }): Promise<{ restoreId: string }>;
        delete(input: { id: string; confirmation: "DELETE" }): Promise<unknown>;
        cancel(): Promise<void>;
        onState(callback: (state: CompanyBackupState) => void): () => void;
      };
      workspaces?: {
        state: () => Promise<{ local: boolean; name: string; origin?: string }>;
        menu: () => Promise<void>;
      };
      /** Saved servers and the active one (desktop Server menu). Present on
       * the local server's UI; a remote server's page sees a reduced bridge. */
      environments?: {
        state: () => Promise<{
          localOrigin: string;
          localName?: string;
          remote: boolean;
          activeId: string;
          usingCompanion?: boolean;
          companionName?: string | null;
          environments: Array<{ id: string; name: string; origin: string }>;
        }>;
        switch: (id: string) => Promise<void>;
        useCompanion: () => Promise<void>;
        addFromLink: (link: string, name?: string) => Promise<boolean | void>;
        forget: (id: string) => Promise<void>;
        onOpenSettings?: (callback: (computerId?: string | null) => void) => () => void;
      };
      /** Local main-window only. Hosted renderers cannot grant themselves access. */
      computerSharing?: {
        state(id: string): Promise<DesktopComputerSharing>;
        chooseFolder(): Promise<DesktopSharedFolder | null>;
        save(id: string, grant: Pick<DesktopComputerSharing, "folders" | "terminal" | "computer">): Promise<DesktopComputerSharing | null>;
        revoke(id: string): Promise<DesktopComputerSharing>;
      };
      getCapabilities(): Promise<DesktopCapabilities>;
      onCapabilitiesChanged(cb: (capabilities: DesktopCapabilities) => void): () => void;
      remoteClient?: {
        active: boolean;
        state(): Promise<DesktopRemoteClientState>;
        pair(endpoint: string, code: string): Promise<DesktopRemoteClientState>;
        disconnect(): Promise<DesktopRemoteClientState>;
      };
      /** Keep this computer awake for scheduled routines; absent on remote
       * server pages and in older desktop builds. */
      routines?: {
        wakeState(): Promise<DesktopRoutineWake>;
        keepAwake(enabled: boolean): Promise<DesktopRoutineWake>;
      };
      ollamaMemory?: {
        state(): Promise<DesktopOllamaMemory>;
        set(enabled: boolean): Promise<DesktopOllamaMemory>;
      };
      /** Atomic Live HUD and overlay (src/lib/atomic-live.ts); absent on remote pages and older builds. */
      atomicLive?: import("../lib/atomic-live").AtomicLiveBridge;
      /** System-wide dictation; absent on remote pages and older builds. */
      dictation?: {
        state(): Promise<DesktopDictationState>;
        /** `options` is ignored by current builds (kept for older preloads). */
        set(patch: Partial<Omit<DesktopDictationSettings, "disabledApps" | "recentApps" | "shortcutChosen">> & { appEnabled?: { bundleId: string; enabled: boolean } },
          options?: { inAppShortcut?: string }): Promise<DesktopDictationState>;
        requestPermission(kind: "microphone" | "accessibility" | "inputMonitoring"): Promise<boolean>;
        openPrivacySettings(kind: "microphone" | "accessibility" | "inputMonitoring"): Promise<void>;
        downloadEngine(engine: "apple" | "parakeet" | "windows"): Promise<boolean>;
        setStrings(strings: Record<string, string>): Promise<void>;
        onState(cb: (state: DesktopDictationState) => void): () => void;
      };
      /** Show and tell (electron/show-and-tell.mjs); absent on remote pages and older builds. */
      pointAndAsk?: import("../lib/show-and-tell").ShowAndTellBridge;
      /** Sign in with chieOS (electron/stiki-signin.mjs). Local shell only. */
      stiki?: {
        state(): Promise<StikiSignInState>;
        signIn(provider: StikiProvider): Promise<StikiSignInState>;
        cancel(): Promise<StikiSignInState>;
        signOut(): Promise<StikiSignInState>;
        onState(cb: (state: StikiSignInState | null) => void): () => void;
      };
      companionAccount?: {
        state(): Promise<CompanionAccountState>;
        requestCode(email: string): Promise<CompanionAccountState>;
        verifyCode(email: string, code: string): Promise<CompanionAccountState>;
        retry(): Promise<CompanionAccountState>;
        signOut(): Promise<CompanionAccountState>;
      };
      /** Local-shell-only bridge for trusted approval-mode transitions. It is
       * absent on remote server pages and in older desktop builds. */
      approvals?: {
        setMode(
          botId: string,
          mode: import("../../shared/approval-mode").ApprovalMode,
          options?: { approvePlan?: boolean; acknowledgeLocalAuto?: boolean; threadId?: string; threadOnly?: boolean; allThreads?: boolean;
            modelSelection?: import("../state/store").ModelSelection; updateBotDefault?: boolean },
        ): Promise<import("../state/store").Bot>;
        /** Workspace-wide GOD MODE over the private desktop channel. */
        setGodMode?(enabled: boolean): Promise<{ godMode: boolean }>;
        /** Settings > Permissions changes that loosen, over the private desktop channel. */
        setPermissions?(settings: import("../../shared/permission-settings").PermissionSettings): Promise<import("../../shared/permission-settings").PermissionSettings>;
      };
      localControl: {
        status(): Promise<LinuxLocalControlStatus>;
        enable(): Promise<LinuxLocalControlStatus>;
        disable(): Promise<LinuxLocalControlStatus>;
        retry(): Promise<LinuxLocalControlStatus>;
      };
      /** Arms one user-initiated display capture request from this frame. */
      beginScreenPreviewIntent(): boolean;
      screenFrame(): Promise<string | null>;
      androidDevice?: {
        status(): Promise<AndroidDeviceStatus>;
        frame(serial: string): Promise<{ serial: string; dataUrl: string }>;
        input(serial: string, payload: AndroidDeviceInput): Promise<void>;
      };
      /** Start native dictation. Call mode supplies endpointMs so silence
       * finalizes a turn; composer dictation omits it and remains manual.
       * owner ("atomicLive") is echoed on this session's events. */
      speechStart(options?: { endpointMs?: number; owner?: string }): Promise<void>;
      speechStop(): Promise<void>;
      /** Finish capture and emit the recognizer's final transcript. */
      speechFinish?(): Promise<void>;
      onSpeechTranscript(
        cb: (line: { partial?: boolean; text?: string; error?: string; owner?: string }) => void,
      ): () => void;
      onSpeechEnd(cb: (info: { code: number | null; reason?: string; owner?: string }) => void): () => void;
      /** Absolute path of a dropped File ("" when the drag carried no
       * file on disk). Absent in older builds of the shell. */
      getPathForFile?(file: File): string;
      /** TCC status: granted|denied|not-determined|unknown (accessibility:
       * granted|not-granted). screen is cached per process by macOS 15+:
       * "granted" is reliable, anything else may be a grant that applies
       * only after Atomic restarts. Older shells return only mic. */
      permStatus(): Promise<{ mic: string; screen?: string; accessibility?: string }>;
      /** Asks macOS for Screen Recording so Atomic is listed in System
       * Settings; the status afterwards. Absent in older shells. */
      permRequestScreen?(): Promise<string>;
      /** Asks macOS for Accessibility so Atomic is listed in System
       * Settings; true when already granted. Absent in older shells. */
      permRequestAccessibility?(): Promise<boolean>;
      /** Triggers the macOS microphone prompt; resolves true when granted. */
      permRequestMic(): Promise<boolean>;
      /** Opens System Settings on a privacy pane: mic|screen|speech|accessibility. */
      permOpenSettings(pane: "mic" | "screen" | "speech" | "accessibility"): Promise<void>;
      /** Relaunch the local macOS app after a permission grant. */
      relaunch?(): Promise<boolean>;
      /** Copies an engine install command and opens a blank terminal. False
       * when no terminal could be launched; the clipboard still has it. */
      /** "ran": macOS Terminal is running a command the server declared; true: opened, paste it. */
      openInstallTerminal?(command: string): Promise<boolean | "ran">;
      /** Opens an http(s) link in the browser profile the person chose, or the default browser. */
      openExternal?(url: string): Promise<boolean>;
      /** Browsers and profiles on this computer, and the saved choice for
       * opening links. Absent in older shells. */
      browserChoices?(): Promise<{ choice: BrowserChoice | null; browsers: BrowserWithProfiles[] }>;
      /** Save where links open. */
      setBrowserChoice?(choice: BrowserChoice): Promise<BrowserChoice>;
      /** The organisation's setup defaults from its MDM profile; nulls when unmanaged. */
      managedSetup?(): Promise<{ googleSignIn: "required" | "suggested" | null; googleDomain: string | null }>;
      /** Quit Atomic. */
      quitApp?(): Promise<boolean>;
      /** Recolor the native window chrome for a skin; absent on older builds. */
      applySkin?(skin: string): Promise<boolean>;
      /** The renderer-drawn Windows caption buttons; absent outside the
       * frameless Windows shell (macOS/Linux/browser keep native chrome). */
      windowControls?: {
        minimize(): Promise<boolean>;
        toggleMaximize(): Promise<boolean>;
        close(): Promise<boolean>;
        state(): Promise<{ maximized: boolean }>;
        onMaximizedChanged(cb: (maximized: boolean) => void): () => void;
      };
      /** Receives a GitHub package URL opened through chibi://install. */
      onPackageInstall?(cb: (url: string) => void): () => void;
      /** A Team Room invite opened through chibi://join/<token>. */
      onTeamRoomJoin?(cb: (link: string) => void): () => void;
      /** The desktop shell's app-menu Preferences… item was activated; open
       * app Settings. Local-shell only: remote server pages never receive
       * the channel, and the bridge is absent in the browser. */
      clipboardSettings?: { get(): Promise<import("../../shared/clipboard-settings").ClipboardSettings>; save(next: Partial<import("../../shared/clipboard-settings").ClipboardSettings>): Promise<import("../../shared/clipboard-settings").ClipboardSettings> };
      onOpenAppSettings?(cb: (section?: "organization" | "clipboard") => void): () => void;
      /** View menu zoom: the menu sends "in" | "out" | "reset"; setApp applies
       * the persisted app-wide level as real page zoom in the main process.
       * Local shell only; absent in the browser and on remote pages. */
      zoom?: {
        setApp(factor: number): void;
        onMenu(cb: (direction: "in" | "out" | "reset") => void): () => void;
      };
      /** Updates the native Dock/taskbar unread indicator. */
      setUnreadCount?(count: number): void;
      /** Opens a live desktop as a sandboxed window owned by OpenMausBot. */
      desktopViewer?: {
        open(url: string, title: string, contextId: string): Promise<boolean>;
        /** Closes the live-desktop window, but only when it belongs to this bot. */
        close(contextId: string): Promise<boolean>;
        /** The current viewer state, for a panel to initialize from on mount. */
        currentState(): Promise<{ open: boolean; contextId: string | null }>;
        onState(cb: (state: { open: boolean; contextId: string | null }) => void): () => void;
      };
      /** Two Local VM viewers embedded in one app window. URLs are accepted
       * only by main-process validation and never return over this bridge. */
      desktopWorkspace?: {
        open(input: {
          contextId: string;
          url: string;
          title: string;
          bounds: DesktopWorkspaceBounds;
        }): Promise<DesktopWorkspaceState>;
        layout(items: Array<{
          contextId: string;
          bounds: DesktopWorkspaceBounds;
          visible: boolean;
        }>): Promise<boolean>;
        setInteractive(contextId: string | null): Promise<boolean>;
        close(contextId?: string): Promise<boolean>;
        onState(cb: (state: DesktopWorkspaceState) => void): () => void;
      };
      /** Native folder picker; resolves null when the user cancels. */
      pickFolder?(current?: string): Promise<string | null>;
      /** Native folder picker for an import backup; null when cancelled. */
      pickImportFolder?(): Promise<string | null>;
      /** Writes the redacted diagnostics report to a user-chosen file;
       * resolves the path, or null when cancelled. */
      exportDiagnostics?(): Promise<string | null>;
      /** A PNG data URL of this window for a feedback report, or null. */
      captureFeedbackScreenshot?(): Promise<string | null>;
      /** Watch-Along: the player rectangle as a JPEG data URL, long edge 768 px. */
      watchCaptureFrame?(rect: { x: number; y: number; width: number; height: number }): Promise<{ dataUrl: string; width: number; height: number } | null>;
      /** Watch-Along on-device speech (electron/watch-audio.mjs): whether this
       * computer can hear the player, start and stop hearing it, and its events. */
      watchAudioSupport?(): Promise<WatchAudioSupport>;
      watchAudioStart?(options?: { engine?: "apple" | "parakeet" }): Promise<WatchAudioSupport | "helper-failed">;
      watchAudioStop?(): Promise<void>;
      onWatchAudio?(cb: (message: WatchAudioMessage) => void): () => void;
      watchAudioOpenPrivacy?(): Promise<boolean>;
      /** Sends one feedback report to Chibitek (Stiki, platform atomic).
       * Rejects with a sentence the form can show. */
      submitFeedback?(input: {
        type: "bug" | "idea";
        description: string;
        email?: string;
        includeScreenshot?: boolean;
        screenshotDataUrl?: string | null;
        includeDiagnostics?: boolean;
      }): Promise<{ id: string | null }>;
      /** Help menu asked for the feedback form. */
      onOpenFeedback?(cb: (kind: "bug" | "idea") => void): () => void;
      /** Asks where to save a bot-created file (inside ~/.openmausbot), copies
       * it there and reveals it. Resolves the chosen path, or null if the
       * user cancelled the dialog. */
      saveFile?(filePath: string): Promise<string | null>;
      /** Save a provider credential through Electron's OS-backed store. */
      setCredential?(
        name: "xaiApiKey" | "boxToken" | "opencodeGoApiKey" | "ollamaCloudApiKey" | "mistralApiKey" | "anthropicApiKey" | "openaiCompatApiKey" | "ttsKey" | "fishAudioKey" | "openaiImageApiKey" | "customImageApiKey",
        value: string,
      ): Promise<ConfigStatus>;
      /** Save (or, with "", remove) an added provider account's key through
       * Electron's OS-backed store. Resolves the server's account listing. */
      setInstanceKey?(instanceId: string, value: string): Promise<unknown>;
      /** In-app auto-update (packaged app only; dormant in dev). onState
       * fires immediately with the current state, then on transitions. */
      updater?: {
        check(): Promise<void>;
        download(): Promise<void>;
        /** apply the download: quit-and-install, or copy the command and open a terminal */
        install(): Promise<void>;
        /** one-time administrator approval so this account may replace the app; updates then run unattended */
        allowUpdates?(): Promise<UpdaterState>;
        /** follow stable ("latest") or the internal testers' ring ("beta") */
        setChannel?(channel: UpdateChannel): Promise<UpdaterState>;
        /** download new versions on their own and install them at the next quit */
        setAutoUpdate?(on: boolean): Promise<UpdaterState>;
        onState(cb: (s: UpdaterState) => void): () => void;
      };
    };
  }
}

export interface LinuxLocalControlStatus {
  enabled: boolean;
  status: "disabled" | "checking" | "starting" | "ready" | "error" | "stopped" | "unavailable";
  reasonCode?: string;
  message?: string;
  driverPath?: string;
  driverVersion?: string;
  driverSource?: "bundled" | "environment" | "user-local" | "path";
  session?: "x11" | "wayland" | "headless" | "unknown";
  compositor?: "gnome-mutter";
  warnings?: Array<{ label: string; status: string; message: string; detail?: string }>;
}

/** "latest" is stable for everyone; "beta" is Early updates (internal testers). */
export type UpdateChannel = "latest" | "beta";

export interface UpdaterState {
  status:
    | "idle"
    | "checking"
    | "available"
    | "downloading"
    /** downloaded bytes are being staged by the native macOS updater */
    | "preparing"
    | "downloaded"
    | "installing"
    /** the command is on the clipboard; the user finishes in a terminal */
    | "handed-off"
    | "error";
  version?: string;
  percent?: number;
  message?: string;
  /** native work may still be running; recovery requires an app restart */
  retryable?: boolean;
  /**
   * How the download gets applied. "restart" quits and installs in place;
   * "handoff" copies the install command and opens a terminal so the user
   * can finish — Ubuntu .deb (and rpm/pacman) builds use this.
   */
  installMode?: "restart" | "handoff";
  /** hand-off only: the install command, already on the clipboard */
  command?: string;
  /** hand-off only: whether a terminal was opened to paste it into */
  terminalOpened?: boolean;
  /** macOS would ask for an administrator password to replace this copy of the
   * app (a PKG install leaves it owned by root); automatic downloads wait */
  adminRequired?: boolean;
  /** one approval from this account fixes adminRequired (Allow updates) */
  adminRepairable?: boolean;
  /** why the last approval did not go through */
  adminMessage?: string;
  /** this app's own version */
  appVersion?: string;
  /** the update ring this install follows */
  channel?: UpdateChannel;
  /** Install updates automatically (on unless the person turned it off) */
  autoUpdate?: boolean;
  /** whether this platform's release has an internal ring (macOS only) */
  channelsAvailable?: boolean;
  /** UpdateMode=managed in the organisation's MDM profile: the MDM installs
   * new versions and this app never checks or downloads one itself */
  updatesManaged?: boolean;
  /** the update ring the organisation's MDM profile set (UpdateChannel), or
   * null when the profile leaves it to the person */
  managedChannel?: "stable" | "beta" | null;
}

export interface CompanionAccountState {
  available: boolean;
  /** This build has no secure-access control plane; hide those entry points. */
  unconfigured?: boolean;
  status: "signed-out" | "connecting" | "ready" | "error";
  email?: string;
  endpoint?: string;
  message?: string;
}

export type AndroidUsbDevice = {
  serial: string;
  state: string;
  connection: "usb";
  model: string;
  product?: string;
  transportId?: string;
};

export type AndroidDeviceStatus = {
  available: boolean;
  reasonCode?: "adb-unavailable" | "adb-failed";
  message?: string;
  devices: AndroidUsbDevice[];
};

export type AndroidDeviceInput =
  | { type: "tap"; x: number; y: number; width: number; height: number }
  | {
      type: "swipe";
      fromX: number;
      fromY: number;
      toX: number;
      toY: number;
      durationMs: number;
      width: number;
      height: number;
    }
  | { type: "key"; key: string; width?: number; height?: number }
  | { type: "text"; text: string; width?: number; height?: number };

export type StikiProvider = "google" | "microsoft";

/** Why a Chibitek sign-in did not finish (electron/stiki-signin.mjs). */
export type StikiSignInError =
  | "unverifiedIdentity"
  | "membershipArchived"
  | "notInvited"
  | "expired"
  | "cancelled"
  | "sessionEnded"
  | "network"
  | "storeUnavailable"
  | "failed";

export interface StikiSignInState {
  status: "signedOut" | "waiting" | "finishing" | "signedIn";
  provider: StikiProvider | null;
  error: StikiSignInError | null;
  name?: string;
  orgName?: string | null;
}
