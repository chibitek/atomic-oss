import { CollaborationRow } from "./CollaborationRow";
import { WorkspaceNameField, WorkspaceTimeZoneField } from "./WorkspaceNameField";
// Workspace tabs follow settings-map.ts; per-bot settings live in BotSettingsDialog.
import { useEffect, useRef, useState } from "react";
import { Coins, FlaskConical, FolderGit2, Search, Sparkles, Store, TabletSmartphone, User, UserRound, X } from "lucide-react";
import { api, setWorkspaceGodMode, useStore, type AppSettingsSection, type ConfigStatus } from "@/state/store";
import { browserAvailable, browserUnavailableReason, builtInBrowserEnabled, godModeEnabled, showToolCallsEnabled, skillAuthoringEnabled } from "@/lib/feature-flags";
import { TerminalFeatureRows, type TerminalFeature } from "./TerminalFeatureRows";
import { localeChoices, type LocaleKey } from "@/locales";
import { t } from "@/lib/i18n";
import { withTourReset } from "@/lib/guided-tour";
import { completionPatch } from "@/lib/onboarding";
import { ApiKeyRow, ProviderKeyRows, VpsConnection } from "./ApiKeys";
import { useUpdaterState } from "@/lib/updater";
import type { UpdateChannel } from "@/types/ogb";
import { EnginesSettings, PayPerUseEngines } from "./EnginesSettings";
import { ProviderAccounts } from "./ProviderAccounts";
import { DictationShortcutRow } from "./DictationShortcutSettings";
import { BrowserChoiceRow } from "./BrowserChoiceSettings";
import { EngineTiersSection } from "./EngineTiersSection";
import { LocalModelsSettings } from "./LocalModelsSettings";
import { LocalComputerSection } from "./LocalComputerSection";
import { CompanionSection } from "./CompanionSection";
import { ServerPairingCard } from "./ServerPairingCard";
import { ConnectedAssistantsSection } from "./ConnectedAssistantsSection";
import { PeopleSection } from "./PeopleSection";
import { ActivitySection } from "./ActivitySection";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { CustomDomainSettings } from "./CustomDomainSettings";
import { BrowserProfilesManager } from "./BrowserProfilesManager";
import { RemoteComputerSection } from "./RemoteComputerSection";
import { ConnectedWorkspacesSettings } from "./ConnectedWorkspacesSettings";
import { OrganizationSettings } from "./OrganizationSettings";
import { Card, ManagedByOrganization, SettingRow, SettingsTabs, Switch } from "./SettingsPrimitives";
import { AutoUpdateRow } from "./AutoUpdateSettings";
import { MarketplaceBody } from "./PluginsPanel";
import { McpServersPanel } from "./McpServersPanel";
import { SETTINGS_GROUPS, canonicalSection, groupOfSection, tabMatches, tabOfSection, type SettingsGroup, type SettingsGroupId } from "@/lib/settings-map";
import { inAppFeedbackAvailable, openFeedback } from "@/lib/feedback";
import { FullAccessWarning } from "./FullAccessWarning";
import { effortLabel } from "./ModelPicker";
import { EFFORT_LEVELS, isEffortLevel } from "../../shared/wire";
import { shortcutLabel } from "./ShortcutHint";
import { UsageSection } from "./UsageSection";
import { LicenseExpiryBanner } from "./LicenseExpiryBanner";
import { WorkspacesSection, workspacesAvailable } from "./WorkspacesSection";
import { SkinPicker } from "./SkinPicker";
import { RoomTurnTimeoutSettings } from "./RoomTurnTimeoutSettings";
import { PrimaryBotSettings } from "./PrimaryBotSettings";
import { AppVoiceSettings } from "./AppVoiceSettings";
import { PersonalBotSettings } from "./PersonalBot";
import { NexusMemorySettings } from "./NexusMemorySettings";
import { AboutMeSettings } from "./AboutMeSettings";
import { StikiSignInSettings } from "./StikiSignInSettings";
import { PawSettings } from "./PawSettings";
import { ThreadConcurrencySettings } from "./ThreadConcurrencySettings";
import { SharedDeliverableSettings } from "./SharedDeliverableSettings";
import { ThreadCleanupSettings } from "./ThreadCleanupSettings";
import { ReposSettings } from "./Repos";
import { DefaultBotSettings } from "./NewBotDialog";
import { WorkspaceBackupSettings } from "./WorkspaceBackupSettings";
import { CompanyBackupSettings } from "./CompanyBackupSettings";
import { SetupChecklist } from "./setup/SetupChecklist";
import { AccountsSettings } from "./AccountsSettings";
import { VaultSettings } from "./VaultSettings";
import { AddonsSettings } from "./AddonsSettings";
import { ClipboardSettings } from "./ClipboardSettings";
import { DictationSettings } from "./DictationSettings"; import { PermissionsSettings } from "./PermissionsSettings";
import { WatchAlongSettings } from "./watch/WatchAlongSettings";
import { cn } from "@/lib/cn";
import { setShowThreads, useShowThreads } from "@/lib/thread-preferences";
import { settingsDialogView } from "@/lib/zoom";
/** Name and email save on blur; shared context has its own autosave. */
function ProfileFields() {
  const { state, dispatch } = useStore();
  const [name, setName] = useState(state.config?.profile?.name ?? "");
  const [email, setEmail] = useState(state.config?.profile?.email ?? "");
  useEffect(() => {
    setName(state.config?.profile?.name ?? "");
    setEmail(state.config?.profile?.email ?? "");
  }, [state.config?.profile?.name, state.config?.profile?.email]);
  const save = () => {
    void fetch("/api/config", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ profile: { name: name.trim(), email: email.trim().toLowerCase() } }),
    })
      .then((r) => { if (!r.ok) throw new Error("Profile save failed"); return r.json(); })
      .then((config: ConfigStatus) => {
        if (config.profile) dispatch({ type: "profileSaved", profile: { name: config.profile.name, email: config.profile.email } });
      })
      .catch(() => {});
  };
  const inputClass =
    "w-full rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[14px] text-ink placeholder:text-ink-secondary focus:border-hairline focus:outline-none";
  return (
    <div className="flex flex-col gap-3">
      <input aria-label={t("settings.profile.name")} value={name} onChange={(e) => setName(e.target.value)} onBlur={save} placeholder={t("settings.profile.name")} className={inputClass} />
      <input
        type="email"
        aria-label={t("phone.signIn.email")}
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        onBlur={save}
        placeholder="you@example.com"
        className={inputClass}
      />
      <AboutMeSettings />
    </div>
  );
}

/** UpdateMode=managed: the organisation's MDM installs new versions, so the
 * row explains that instead of offering a check. */
export function ManagedUpdatesRows({ channel }: { channel: "stable" | "beta" | null }) {
  return (
    <>
      <SettingRow title={t("settings.updates.title")} subtitle={t("settings.updates.managed")}>
        <ManagedByOrganization />
      </SettingRow>
      {channel && <EarlyUpdatesRow channel={channel === "beta" ? "beta" : "latest"} managedChannel={channel} />}
    </>
  );
}

function UpdatesRow() {
  const s = useUpdaterState();
  if (!window.ogb?.updater) return null;
  const updater = window.ogb.updater;
  if (s?.updatesManaged) return <ManagedUpdatesRows channel={s.managedChannel ?? null} />;
  const label =
    s?.status === "checking"
      ? t("settings.updates.checking")
      : s?.status === "available"
        ? t("settings.updates.available", { version: s.version ?? "" })
        : s?.status === "downloading"
          ? s.percent == null
            ? t("settings.updates.startingDownload")
            : t("settings.updates.downloading", { percent: Math.round(s.percent) })
          : s?.status === "preparing"
            ? t("settings.updates.preparing")
            : s?.status === "downloaded"
              ? s.installMode === "handoff"
                ? t("settings.updates.readyInstall", { version: s.version ?? "" })
                : t("settings.updates.ready", { version: s.version ?? "" })
              : s?.status === "installing"
                ? s.message ||
                  (s.installMode === "handoff"
                    ? t("settings.updates.openingTerminal")
                    : t("settings.updates.restarting"))
                : s?.status === "handed-off"
                  ? t("settings.updates.handedOff")
                  : s?.status === "error"
                    ? t("settings.updates.failed", { message: s.message ?? t("settings.updates.unknownError") })
                    : t("settings.updates.latest");
  const version = s?.appVersion
    ? t("settings.updates.versionChannel", {
        version: s.appVersion,
        channel: t(s.channel === "beta" ? "settings.updates.channel.beta" : "settings.updates.channel.latest"),
      })
    : "";
  return (
    <>
      <SettingRow
        title={t("settings.updates.title")}
        subtitle={version ? <><span className="block">{version}</span>{label}</> : label}
      >
        <button
          onClick={() => {
            if (s?.status === "available") return void updater.download();
            if (s?.status === "downloaded") return void updater.install();
            void updater.check();
          }}
          disabled={
            s?.status === "checking" || s?.status === "downloading" || s?.status === "preparing" ||
            s?.status === "installing" || s?.retryable === false
          }
          className="ui-button"
        >
          {s?.retryable === false
            ? t("settings.updates.quitReopen")
            : s?.status === "available"
              ? t("settings.updates.download")
              : s?.status === "downloaded"
                ? s.installMode === "handoff"
                  ? t("settings.updates.install")
                  : t("settings.updates.restart")
                : s?.status === "preparing"
                  ? t("settings.updates.preparingShort")
                  : s?.status === "installing"
                    ? s.installMode === "handoff"
                      ? t("settings.updates.opening")
                      : t("settings.updates.restartingShort")
                    : t("settings.updates.check")}
        </button>
      </SettingRow>
      {updater.setAutoUpdate && <AutoUpdateRow enabled={s?.autoUpdate !== false} handOff={s?.installMode === "handoff"} needsApproval={Boolean(s?.adminRepairable)} approvalMessage={s?.adminMessage} />}
      {s?.channelsAvailable && updater.setChannel && <EarlyUpdatesRow channel={s.channel ?? "latest"} managedChannel={s.managedChannel ?? null} />}
    </>
  );
}

/** Off for everyone; internal testers turn it on to get builds before they
 * are promoted to stable (scripts/release-promote.mjs). When the
 * organisation's MDM profile sets UpdateChannel, its ring wins and the row
 * shows it locked instead of the switch (electron/managed-prefs.mjs). */
export function EarlyUpdatesRow({
  channel,
  managedChannel = null,
}: {
  channel: UpdateChannel;
  managedChannel?: "stable" | "beta" | null;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const enabled = channel === "beta";
  if (managedChannel) {
    return (
      <SettingRow
        title={t("settings.updates.early.title")}
        subtitle={t(typeof window !== "undefined" && window.ogb?.platform && window.ogb.platform !== "darwin" ? "settings.updates.early.managedComputer" : "settings.updates.early.managed", {
          channel: t(managedChannel === "beta" ? "settings.updates.channelBeta" : "settings.updates.channelStable"),
        })}
      >
        <ManagedByOrganization />
      </SettingRow>
    );
  }
  const toggle = () => {
    setSaving(true);
    setError("");
    window.ogb?.updater?.setChannel?.(enabled ? "latest" : "beta")
      .catch(() => setError(t("settings.updates.early.failed")))
      .finally(() => setSaving(false));
  };
  return (
    <SettingRow
      title={t("settings.updates.early.title")}
      subtitle={t("settings.updates.early.subtitle")}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch checked={enabled} disabled={saving} aria-label={t("settings.updates.early.title")} onClick={toggle} />
    </SettingRow>
  );
}

/** The effort every new bot starts with. The server skips a level the new
 * bot's engine does not offer, and a bot's own choice always wins. */
function NewBotEffortRow() {
  const { state, dispatch } = useStore();
  const current = state.config?.newBots?.effort ?? "";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async (value: string) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ newBots: { effort: isEffortLevel(value) ? value : null } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.newBotEffort.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      title={t("settings.newBotEffort.title")}
      subtitle={t("settings.newBotEffort.subtitle")}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <select
        value={current}
        disabled={saving}
        aria-label={t("settings.newBotEffort.aria")}
        onChange={(event) => void save(event.target.value)}
        className="min-h-8 w-full max-w-[240px] rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink focus:border-focus disabled:cursor-wait disabled:opacity-50"
      >
        <option value="">{t("settings.newBotEffort.default")}</option>
        {EFFORT_LEVELS.map((level) => (
          <option key={level} value={level}>
            {effortLabel(level)}
          </option>
        ))}
      </select>
    </SettingRow>
  );
}

/** Clears the tour's steps and opens it again on the live interface. */
function ReplayAppTourButton() {
  const { state, dispatch } = useStore();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <div>
      <button
        disabled={saving}
        onClick={() => {
          setSaving(true);
          setFailed(false);
          void api("/api/config", {
            method: "PUT",
            body: JSON.stringify({ onboarding: {
              // Upgraded users may have completed only the legacy browser gate.
              ...(!state.config?.onboarding?.completedAt ? completionPatch().onboarding : {}),
              hintsSeen: withTourReset(state.config?.onboarding),
            } }),
            signal: AbortSignal.timeout(10_000),
          })
            .then((config) => {
              dispatch({ type: "configStatus", config });
              dispatch({ type: "toggleTour", open: true });
            })
            .catch(() => setFailed(true))
            .finally(() => setSaving(false));
        }}
        className="ui-button"
      >
        {t("settings.welcome.appTour")}
      </button>
      {failed && <p role="alert" className="mt-2 text-[13px] text-danger">{t("onboarding.tour.error")}</p>}
    </div>
  );
}

function ReplayTourRow() {
  const { dispatch } = useStore();
  return (
    <SettingRow title={t("settings.welcome.title")} subtitle={t("settings.welcome.subtitle")}>
      <div className="flex flex-wrap gap-2">
        <ReplayAppTourButton />
        <button
          onClick={() => dispatch({ type: "toggleWelcome", open: true })}
          className="ui-button"
        >
          {t("settings.welcome.replay")}
        </button>
      </div>
    </SettingRow>
  );
}

function LanguageRow() {
  const { state, dispatch } = useStore();
  const current = state.config?.language ?? "";
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const save = async (language: string) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ language }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.language.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      title={t("settings.language.title")}
      subtitle={t("settings.language.subtitle")}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <select
        value={current}
        disabled={saving}
        aria-label={t("settings.language.aria")}
        onChange={(event) => void save(event.target.value)}
        className="min-h-8 w-full max-w-[240px] rounded-lg border border-hairline/40 bg-inset px-2.5 py-1.5 text-[13px] text-ink focus:border-focus disabled:cursor-wait disabled:opacity-50"
      >
        <option value="">{t("settings.language.system")}</option>
        {localeChoices.map(({ code, label }) => (
          <option key={code} value={code}>
            {label}
          </option>
        ))}
      </select>
    </SettingRow>
  );
}

function ShowThreadsRow() {
  const enabled = useShowThreads();
  return (
    <SettingRow title={t("settings.threadDisplay.title")} subtitle={t("settings.threadDisplay.subtitle")}>
      <Switch
        checked={enabled}
        aria-label={t("settings.threadDisplay.show")}
        onClick={() => setShowThreads(!enabled)}
      />
    </SettingRow>
  );
}

function ToolCallsRow() {
  const { state, dispatch } = useStore();
  const enabled = showToolCallsEnabled(state.config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const toggle = async () => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ features: { showToolCalls: !enabled } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.toolCalls.error"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingRow
      title={t("settings.toolCalls.title")}
      subtitle={<>{t("settings.toolCalls.subtitle")} {t("settings.toolCalls.detail")}</>}
      message={error ? <p role="alert" className="text-danger">{error}</p> : null}
    >
      <Switch
        checked={enabled}
        aria-label={t("settings.toolCalls.aria")}
        disabled={saving}
        onClick={() => void toggle()}
        className="disabled:cursor-wait disabled:opacity-50"
      />
    </SettingRow>
  );
}

/** Workspace GOD MODE. Turning it on needs the desktop app's private bridge
 * (and its warning); turning it off works from any client. */
function GodModeCard({ remoteActive }: { remoteActive: boolean }) {
  const { state, dispatch } = useStore();
  const enabled = godModeEnabled(state.config);
  const available = state.config?.godMode?.available !== false;
  const canTurnOn = !remoteActive && Boolean(window.ogb?.approvals?.setGodMode);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const change = async (next: boolean) => {
    if (saving) return;
    setConfirming(false);
    setSaving(true);
    setError("");
    try {
      dispatch({ type: "configStatus", config: await setWorkspaceGodMode(next) });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.godMode.error"));
    } finally {
      setSaving(false);
    }
  };

  const note = !available
    ? t("settings.godMode.unavailable")
    : !enabled && !canTurnOn
      ? t("settings.godMode.desktopOnly")
      : enabled ? t("settings.godMode.on") : t("settings.godMode.off");

  return (
    <Card title={t("settings.godMode.title")} subtitle={t("settings.godMode.subtitle")}>
      <div className="flex items-center justify-between gap-4">
        <div className={cn("min-w-0 text-[12px] leading-relaxed", enabled ? "text-danger" : "text-ink-secondary")}>{note}</div>
        <Switch
          checked={enabled}
          aria-label={t("settings.godMode.aria")}
          disabled={saving || (!enabled && (!available || !canTurnOn))}
          onClick={() => enabled ? void change(false) : setConfirming(true)}
          className={cn("disabled:cursor-not-allowed disabled:opacity-50", enabled && "bg-danger")}
        />
      </div>
      {error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}
      <FullAccessWarning
        open={confirming}
        scope="workspace"
        onCancel={() => setConfirming(false)}
        onConfirm={() => void change(true)}
      />
    </Card>
  );
}

function ExperimentalFeaturesRow() {
  const { state, dispatch } = useStore();
  const skillAuthoring = skillAuthoringEnabled(state.config);
  const browser = builtInBrowserEnabled(state.config);
  const desktopBrowser = browserAvailable(state.config);
  const browserInstallable = state.config?.browserEngine?.installable === true;
  const browserBlockedOnWindows = window.ogb?.platform === "win32" && !desktopBrowser && !browserInstallable;
  const [saving, setSaving] = useState<"skillAuthoring" | "browser" | TerminalFeature | null>(null), [error, setError] = useState("");

  const toggle = async (feature: "skillAuthoring" | "browser" | TerminalFeature, next: boolean) => {
    if (saving) return;
    setSaving(feature);
    setError("");
    try {
      const config: ConfigStatus = await api("/api/config", {
        method: "PATCH",
        body: JSON.stringify({ features: { [feature]: next } }),
      });
      dispatch({ type: "configStatus", config });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("settings.experimental.error"));
    } finally {
      setSaving(null);
    }
  };

  return (
    <Card title={t("settings.experimental.title")} subtitle={t("settings.experimental.subtitle")}>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("settings.experimental.skillAuthoring")}</div>
          <div className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">
            {t("settings.experimental.skillAuthoringDetail")}
          </div>
        </div>
        <Switch
          checked={skillAuthoring}
          aria-label={t("settings.experimental.skillAuthoringAria")}
          disabled={saving !== null}
          onClick={() => void toggle("skillAuthoring", !skillAuthoring)}
          className="disabled:cursor-wait disabled:opacity-50"
        />
      </div>
      <div className="mt-4 flex items-center justify-between gap-4 border-t border-hairline/30 pt-4">
        <div className="min-w-0">
          <div className="text-[14px] font-medium text-ink">{t("settings.experimental.browser")}</div>
          <div className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">
            {desktopBrowser
              ? browser
                ? t("settings.experimental.browserOn")
                : t("settings.experimental.browserOff")
              : browserBlockedOnWindows
                ? t("settings.experimental.browserWindows")
                : browserUnavailableReason(state.config)}
          </div>
        </div>
        <Switch
          checked={browser}
          aria-label={t("settings.experimental.browserAria")}
          disabled={saving !== null || (!browser && !desktopBrowser && !browserInstallable)}
          onClick={() => void toggle("browser", !browser)}
          className="disabled:cursor-wait disabled:opacity-50"
        />
      </div>
      <TerminalFeatureRows saving={saving !== null} toggle={toggle} />{error ? <p role="alert" className="mt-2 text-[12px] text-danger">{error}</p> : null}
    </Card>
  );
}

function BrowserProfilesRow() {
  const { state } = useStore();
  const profiles = state.config?.browserProfiles ?? [];
  if (!builtInBrowserEnabled(state.config) && profiles.length === 0) return null;
  return (
    <Card title={t("settings.profiles.title")} subtitle={t("settings.profiles.sharedSubtitle")}>
      <BrowserProfilesManager />
    </Card>
  );
}

/** Writes a redacted diagnostics file to a location the user picks. The
 * report holds versions, configured-or-not booleans and the server.log tail —
 * never credential values (the desktop shell does not read secret fields). */
function DiagnosticsRow() {
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const exportDiagnostics = async () => {
    if (!window.ogb?.exportDiagnostics || exporting) return;
    setExporting(true);
    setResult(null);
    try {
      const path = await window.ogb.exportDiagnostics();
      if (path) setResult({ kind: "success", message: t("settings.diagnostics.saved", { path }) });
    } catch (e) {
      setResult({ kind: "error", message: e instanceof Error ? e.message : String(e) });
    } finally {
      setExporting(false);
    }
  };

  return (
    <SettingRow
      title={t("settings.diagnostics.title")}
      subtitle={t("settings.diagnostics.subtitle")}
      message={result ? (
        <p role={result.kind === "error" ? "alert" : "status"} className={cn("break-all", result.kind === "error" ? "text-danger" : "text-success")}>
          {result.message}
        </p>
      ) : null}
    >
      <button
        onClick={() => void exportDiagnostics()}
        disabled={exporting}
        aria-label={t("settings.diagnostics.aria")}
        className="ui-button"
      >
        {exporting ? t("settings.diagnostics.exporting") : t("settings.diagnostics.export")}
      </button>
    </SettingRow>
  );
}

/** Report a bug or suggest an idea to Chibitek (src/components/FeedbackDialog.tsx).
 * Sits beside Export diagnostics on General > Basics. */
function FeedbackRow() {
  if (!inAppFeedbackAvailable()) return null;
  return (
    <SettingRow title={t("settings.feedback.title")} subtitle={t("settings.feedback.subtitle")}>
      <button onClick={() => openFeedback("idea")} className="ui-button">
        {t("settings.feedback.button")}
      </button>
    </SettingRow>
  );
}

const GROUP_ICONS: Record<SettingsGroupId, typeof User> = {
  general: User,
  marketplace: Store,
  personalBot: UserRound,
  ai: Sparkles,
  devices: TabletSmartphone,
  projects: FolderGit2,
  admin: Coins,
  experimental: FlaskConical,
};

// What a remote client of a hosted workspace may open; the rest describes this computer's own server.
const REMOTE_SECTIONS: ReadonlySet<AppSettingsSection> = new Set<AppSettingsSection>([
  "companion", "appearance", "desktopWorkspaces", "marketplace", "mcpServers",
]);

/** Pay-per-use API keys: the AI providers billed per request. */
function ApiKeysTab() {
  return (
    <>
      <Card
        title={t("settings.aiProviders.keysTitle")}
        subtitle={t("settings.aiProviders.keysSubtitle")}
      >
        <div className="flex flex-col gap-4">
          <div className="text-[11.5px] font-medium uppercase tracking-wide text-ink-secondary">{t("keys.providers.title")}</div>
          <p className="-mt-3 text-[12px] leading-relaxed text-ink-secondary">{t("keys.providers.subtitle")}</p>
          <ProviderKeyRows billing="payPerUse" />
        </div>
      </Card>
      <PayPerUseEngines />
    </>
  );
}

/** A group showing only one of its tabs (General on a remote client shows
 * only Appearance) is named after that tab, so the name matches the page. */
function soloLabelKey(group: SettingsGroup): LocaleKey {
  const full = SETTINGS_GROUPS.find((entry) => entry.id === group.id);
  return full && full.tabs.length > 1 ? group.tabs[0].labelKey : group.labelKey;
}

export function SettingsModal() {
  const { state, dispatch } = useStore();
  const remoteActive = window.ogb?.remoteClient?.active === true;
  const dialogRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  useEffect(() => window.ogb?.environments?.onOpenSettings?.(() => setQuery("")), []);
  useEffect(() => window.ogb?.onOpenAppSettings?.(() => setQuery("")), []);
  const q = query.trim().toLowerCase();
  const ownerOrAdmin = useOwnerOrAdmin();
  const go = (section: AppSettingsSection) => dispatch({ type: "toggleAppSettings", open: true, section });

  // Who sees what. Every rule here is the one the old flat list had.
  const tabAvailable = (id: AppSettingsSection): boolean => {
    if (remoteActive && !REMOTE_SECTIONS.has(id)) return false;
    switch (id) {
      case "desktopWorkspaces": return Boolean(window.ogb?.environments);
      // only the trusted desktop bridge can enroll this computer
      case "organization": return Boolean(window.ogb?.organization) && !remoteActive;
      // the operator's screen for other workspaces exists only where a fleet agent does
      case "workspaces": return workspacesAvailable(state.config);
      // sign-in by email is a hosted server's; the desktop app pairs devices under Remote access
      case "people": return !window.ogb;
      // an assistant on this Mac connects to the desktop app's own server
      case "assistants": return Boolean(window.ogb);
      // the activity log is the desktop owner's, or a browser workspace's admins'
      case "activity": return ownerOrAdmin === true;
      // setup describes this workspace's own computer and plans; a hosted member has none
      case "setup": return ownerOrAdmin !== false;
      // the Private Bot is the person's own: created on their desktop, not by a hosted member
      case "personalBot": return ownerOrAdmin !== false;
      // Nexus memory is the owner's own, written under their Nexus sign-in
      case "memory": return ownerOrAdmin !== false;
      case "permissions": return ownerOrAdmin !== false; // only an Administrator may change it (docs/chibitek/permissions.md)
      // Watch-Along is offered only with Chibitek access (server/watch-along/access.ts)
      case "watchAlong": return state.config?.watchAlong?.access === true;
      default: return true;
    }
  };
  const groups = SETTINGS_GROUPS
    .map((group) => ({ ...group, tabs: group.tabs.filter((tab) => tabAvailable(tab.id)) }))
    .filter((group) => group.tabs.length > 0);
  const matchingGroups = groups
    .map((group) => ({ ...group, tabs: group.tabs.filter((tab) => tabMatches(group, tab, q, t)) }))
    .filter((group) => group.tabs.length > 0);

  // The tab to show: the requested one, its group's first tab this person has, or the first tab anywhere.
  const requested = canonicalSection(state.appSettingsSection);
  const requestedGroup = groups.find((group) => group.id === groupOfSection(requested).id);
  const section: AppSettingsSection = groups.some((group) => group.tabs.some((tab) => tab.id === requested))
    ? requested
    : requestedGroup?.tabs[0]?.id ?? (remoteActive ? "companion" : groups[0]?.tabs[0]?.id ?? "general");
  const group = groups.find((entry) => entry.tabs.some((tab) => tab.id === section)) ?? groups[0];
  const GroupIcon = group ? GROUP_ICONS[group.id] : User;
  const matchingTabs = matchingGroups.flatMap((entry) => entry.tabs);
  const nextVisibleSection = q && !matchingTabs.some((tab) => tab.id === section) ? matchingTabs[0]?.id : undefined;
  const wide = group?.id === "ai" || group?.id === "marketplace";

  useEffect(() => {
    // Translated matches can change without the query changing. Follow the
    // rendered results instead of a second filter with stale effect inputs.
    if (nextVisibleSection) dispatch({ type: "toggleAppSettings", open: true, section: nextVisibleSection });
  }, [dispatch, nextVisibleSection]);

  useEffect(() => {
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const detachView = settingsDialogView(dialog);
    const search = dialog?.querySelector<HTMLInputElement>("[data-settings-search]");
    if (search?.checkVisibility()) search.focus();
    else dialog?.focus();

    const onKey = (event: KeyboardEvent) => {
      // A child editor owns Escape and its focus trap, including while saving.
      if (event.defaultPrevented || (dialog && [...dialog.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"]')]
        .some(child => child.getClientRects().length))) return;
      if (event.key === "Escape") {
        event.preventDefault();
        dispatch({ type: "toggleAppSettings", open: false });
        return;
      }
      if (event.key !== "Tab" || !dialog) return;

      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.checkVisibility() && element.tabIndex !== -1);
      if (focusable.length === 0) {
        event.preventDefault();
        dialog.focus();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;
      if (event.shiftKey && (active === first || !dialog.contains(active))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      detachView();
      previousFocus?.focus();
    };
  }, [dispatch]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-6"
      onMouseDown={(e) => e.target === e.currentTarget && dispatch({ type: "toggleAppSettings", open: false })}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="app-settings-title"
        tabIndex={-1}
        className={cn("flex max-h-[calc(100dvh-24px)] w-full overflow-hidden rounded-2xl border border-hairline/50 bg-panel shadow-2xl outline-none", wide ? "h-[720px] max-w-[1040px]" : "h-[600px] max-w-[880px]")}
      >
        {/* section nav */}
        <span id="app-settings-title" className="sr-only">{t("settings.title")}</span>
        <nav aria-label={t("settings.title")} className="hidden min-h-0 w-[200px] shrink-0 flex-col gap-1 overflow-y-auto border-r border-hairline/40 bg-app/30 p-3 backdrop-blur-xl sm:flex">
          <div className="shrink-0 px-2 py-3 text-[15px] font-semibold text-ink">
            {t("settings.title")}
          </div>
          <div className="mb-2 mt-1 flex min-h-8 shrink-0 items-center gap-2 rounded-lg border border-transparent bg-control/70 px-2.5 py-2 focus-within:border-focus">
            <Search size={14} className="shrink-0 text-ink-secondary" />
            <input
              data-settings-search
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== "Escape") return;
                e.stopPropagation();
                if (query) setQuery("");
                else dispatch({ type: "toggleAppSettings", open: false });
              }}
              placeholder={t("settings.search")}
              aria-label={t("settings.searchAria")}
              className="w-full bg-transparent text-[13px] text-ink placeholder:text-ink-secondary focus:outline-none"
            />
          </div>
          {matchingGroups.length === 0 && (
            <div className="px-2.5 py-4 text-[12.5px] leading-relaxed text-ink-secondary">
              {t("settings.noMatch", { query: query.trim() })}
            </div>
          )}
          {matchingGroups.map((entry) => {
            const Icon = GROUP_ICONS[entry.id];
            const current = entry.id === group?.id;
            const featured = entry.id === "marketplace";
            // While searching, a group lists the tabs that matched, so a
            // setting inside a tab is as easy to find as a whole page.
            const showTabs = Boolean(q) && groups.find((g) => g.id === entry.id)!.tabs.length > 1;
            return (
              <div key={entry.id} className="flex flex-col gap-0.5">
                <button
                  data-settings-group={entry.id}
                  onClick={() => go(entry.tabs[0].id)}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors motion-reduce:transition-none",
                    current ? "bg-control text-ink" : "text-ink-secondary hover:bg-control/50 hover:text-ink",
                    featured && !current && "text-ink",
                  )}
                >
                  <Icon size={15} className={cn("shrink-0", featured && "text-accent")} />
                  <span className="min-w-0 flex-1 leading-snug">{t(entry.labelKey)}</span>
                </button>
                {showTabs && entry.tabs.map((tab) => (
                  <button
                    key={tab.id}
                    onClick={() => go(tab.id)}
                    aria-current={section === tab.id ? "true" : undefined}
                    className={cn(
                      "ml-7 rounded-md px-2 py-1 text-left text-[12px] transition-colors motion-reduce:transition-none",
                      section === tab.id ? "bg-control/70 text-ink" : "text-ink-secondary hover:text-ink",
                    )}
                  >
                    {t(tab.labelKey)}
                  </button>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex shrink-0 flex-col gap-3 border-b border-hairline/30 px-3 py-3 sm:px-5">
            <div className="flex items-center justify-between gap-3">
              <select
                aria-label={t("settings.title")}
                value={section}
                onChange={(event) => {
                  setQuery("");
                  go(event.target.value as AppSettingsSection);
                }}
                className="min-w-0 flex-1 rounded-lg bg-control px-3 py-2 text-[14px] text-ink sm:hidden"
              >
                {groups.map((entry) => entry.tabs.length === 1 ? (
                  <option key={entry.id} value={entry.tabs[0].id}>{t(soloLabelKey(entry))}</option>
                ) : (
                  <optgroup key={entry.id} label={t(entry.labelKey)}>
                    {entry.tabs.map((tab) => (
                      <option key={tab.id} value={tab.id}>{t(tab.labelKey)}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <span className="hidden min-w-0 items-center gap-2 text-[15px] font-semibold text-ink sm:flex">
                <GroupIcon size={16} className={cn("shrink-0", group?.id === "marketplace" ? "text-accent" : "text-ink-secondary")} />
                <span className="truncate">{group ? t(group.tabs.length === 1 ? soloLabelKey(group) : group.labelKey) : null}</span>
              </span>
              <button
                onClick={() => dispatch({ type: "toggleAppSettings", open: false })}
                aria-label={t("settings.close")}
                title={`${t("settings.close")} (${shortcutLabel("close-panel")})`}
                className="ui-icon-button shrink-0"
              >
                <X size={18} />
              </button>
            </div>
            {group && group.tabs.length > 1 && (
              <div className="hidden sm:block">
                <SettingsTabs
                  label={t(group.labelKey)}
                  tabs={group.tabs.map((tab) => ({ id: tab.id, label: t(tab.labelKey) }))}
                  value={section}
                  onChange={go}
                />
              </div>
            )}
          </div>

          <div
            role={group && group.tabs.length > 1 ? "tabpanel" : undefined}
            aria-label={tabOfSection(section) ? t(tabOfSection(section)!.labelKey) : undefined}
            data-settings-tab={section}
            data-tour={section === "marketplace" ? "apps-panel" : undefined}
            className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-4 sm:px-5 sm:pb-5"
          >
            <LicenseExpiryBanner config={state.config} />
            {section === "general" && (
              <>
                <GodModeCard remoteActive={remoteActive} />
                <Card title="Bot collaboration"><CollaborationRow /></Card>
                <Card title={t("settings.profile.title")} subtitle={t("settings.profile.sharedSubtitle")}>
                  <ProfileFields />
                </Card>
                {!remoteActive && <StikiSignInSettings />}
                <WorkspaceNameField /><WorkspaceTimeZoneField />
                <PawSettings />
                <SharedDeliverableSettings />
                <div>
                  <LanguageRow />
                  <DictationShortcutRow />
                  {!remoteActive && <BrowserChoiceRow />}
                  {!remoteActive && <ReplayTourRow />}
                  <UpdatesRow />
                  <DiagnosticsRow />
                  <FeedbackRow />
                </div>
              </>
            )}
            {section === "appearance" && (
              <>
                <Card title={t("settings.skin.title")} subtitle={t("settings.skin.subtitle")}>
                  <SkinPicker />
                </Card>
                <div>
                  <ShowThreadsRow />
                  {!remoteActive && <ToolCallsRow />}
                </div>
              </>
            )}
            {section === "botDefaults" && (
              <>
                <PrimaryBotSettings />
                <div>
                  <NewBotEffortRow />
                  <DefaultBotSettings />
                </div>
                <Card title={t("settings.roomTurns.title")} subtitle={t("settings.roomTurns.subtitle")}>
                  <RoomTurnTimeoutSettings />
                </Card>
                <ThreadConcurrencySettings />
                <ThreadCleanupSettings />
              </>
            )}
            {section === "setup" && <SetupChecklist />}
            {section === "clipboard" && <ClipboardSettings />}
            {section === "dictation" && <DictationSettings />}
            {section === "voice" && <AppVoiceSettings />}
            {section === "watchAlong" && <WatchAlongSettings />}

            {section === "marketplace" && (
              <>
                <p className="text-[13px] leading-relaxed text-ink-secondary">{t("settings.marketplace.intro")}</p>
                <MarketplaceBody embedded onOpenMcp={() => go("mcpServers")} />
              </>
            )}
            {section === "mcpServers" && <McpServersPanel embedded />}
            {section === "permissions" && <PermissionsSettings onOpenApps={() => go("mcpServers")} />}
            {section === "addons" && <AddonsSettings />}

            {section === "personalBot" && <PersonalBotSettings />}
            {section === "memory" && <NexusMemorySettings />}

            {/* AI & accounts */}
            {section === "engines" && (
              <>
                <EnginesSettings />
                <LocalModelsSettings />
              </>
            )}
            {section === "connections" && <ApiKeysTab />}
            {section === "freeModels" && <ProviderAccounts billing="free" />}
            {section === "engineTiers" && <EngineTiersSection />}
            {section === "accounts" && <AccountsSettings />}
            {section === "vault" && <VaultSettings />}
            {section === "assistants" && <ConnectedAssistantsSection />}

            {/* Devices & remote access */}
            {section === "companion" && (
              <>
                <RemoteComputerSection />
                {!remoteActive && <CustomDomainSettings />}
                {/* mints an admin/client session token for anything that isn't the phone companion
                    flow (MCP clients, `chibi pair`, a second desktop app), and pairs phones to a
                    hosted server. Shown for the desktop app's own server (#950) AND when this desktop is
                    a remote client of a hosted workspace: its requests carry that server's session, and
                    Settings there is the only place that server's phones can be paired from (MOCA-84).
                    The server decides who may act — an owner or an admin session — not this gate. */}
                <ServerPairingCard phonePairingBelow={!remoteActive} />
                {!remoteActive && <CompanionSection profileEmail={state.config?.profile?.email} />}
              </>
            )}
            {section === "computer" && (
              <>
                <Card title={t("settings.computers.hosted")} subtitle={t("settings.computers.hostedSubtitle")}>
                  <div className="flex flex-col gap-4">
                    <ApiKeyRow section="box" />
                    <VpsConnection />
                  </div>
                </Card>
                <LocalComputerSection />
              </>
            )}

            {/* Workspaces & repos */}
            {section === "repos" && <ReposSettings />}
            {section === "desktopWorkspaces" && <ConnectedWorkspacesSettings />}
            {section === "backups" && <><WorkspaceBackupSettings /><CompanyBackupSettings /></>}

            {/* Usage & admin */}
            {section === "usage" && <UsageSection />}
            {section === "people" && <PeopleSection />}
            {section === "activity" && <ActivitySection />}
            {section === "workspaces" && <WorkspacesSection />}
            {section === "organization" && window.ogb?.organization && !remoteActive && <OrganizationSettings />}

            {section === "experimental" && (
              <>
                <ExperimentalFeaturesRow />
                <BrowserProfilesRow />
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
