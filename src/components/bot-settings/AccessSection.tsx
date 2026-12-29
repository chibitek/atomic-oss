// Access: where this bot runs, its working folder, its accounts, MCP servers
// and browser toggles, its webhooks, and the standing "always allowed"
// grants. Works on/cloud backend/auto-start VPS, Working folder and Browser
// are moved verbatim from SettingsPanel.tsx; the webhooks list and the
// always-allowed list (the first read-only view of standing grants) are new.
import { useState } from "react";
import { browserUnavailableReason } from "@/lib/feature-flags";
import { LOCAL_PROVIDER_UNSUPPORTED_REASON } from "@/lib/local-computer";
import { FolderOpen, Plus } from "lucide-react";

import { useStore, type AppSettingsSection, type Bot } from "@/state/store";
import { useBotEditor } from "./BotEditorContext";
import { cn, FULL_NAME_CLASS } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { mcpServersForBot, useMcpServers } from "@/lib/mcp-servers";
import { usePersonalConnections } from "@/lib/personal-bot";
import { shortPath } from "@/lib/short-path";
import { useDesktopCapabilities } from "../DesktopCapabilities";
import { CloudBackendPicker } from "../CloudBackendPicker";
import { LocalComputerAutoWarning } from "../LocalComputerAutoWarning";
import { Switch } from "../SettingsPrimitives";
import { ParentReposCard } from "../Repos";
import { AccountsCard } from "./AccountsCard";
import { inputCls } from "./field";
import { ClaudeConnectorsCard } from "./ClaudeConnectorsCard";
import type { useBotSettingsDerived } from "./useBotSettingsDerived";

type ReasonAction = { label: string; onClick: () => void };
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

/** The visible reason under a switch or option that can't be changed right
 * now, with a button to the place that fixes it when there is one. */
export function DisabledReason({ text, action, className }: { text: string; action?: ReasonAction | null; className?: string }) {
  return (
    <p data-disabled-reason="" className={cn("text-[11.5px] leading-snug text-ink-secondary", className)}>
      {text}
      {action && (
        <>
          {" "}
          <button type="button" onClick={action.onClick} className="font-medium text-accent-text underline-offset-2 hover:underline">
            {action.label}
          </button>
        </>
      )}
    </p>
  );
}

/** Buttons that leave this bot's settings for the screen that fixes a reason. */
export function useReasonActions(bot: Bot) {
  const { dispatch } = useStore();
  const { draft } = useBotEditor();
  const appSettings = (section: AppSettingsSection, label: string): ReasonAction => ({
    label,
    onClick: () => {
      dispatch({ type: "toggleSettings", open: false });
      dispatch({ type: "toggleAppSettings", open: true, section });
    },
  });
  return {
    experimentalSettings: appSettings("experimental", t("botAccess.reason.openExperimental")),
    mcpPlugins: {
      label: t("botAccess.reason.openMcpPlugins"),
      onClick: () => {
        dispatch({ type: "toggleSettings", open: false });
        dispatch({ type: "toggleAppSettings", open: true, section: "mcpServers" });
      },
    } satisfies ReasonAction,
    // A bot still being created has no Model page to jump to yet.
    changeEngine: draft ? null : {
      label: t("botAccess.reason.changeEngine"),
      onClick: () => dispatch({ type: "toggleSettings", open: true, section: "model", botId: bot.id }),
    } satisfies ReasonAction,
  };
}

/** Where a bot's shell tools run. Set per bot; each task pins its own copy
 * on its first turn (the server does the pinning — Claude keeps sessions
 * per project folder, so a folder must not move under a live task). The
 * PATCH is made directly rather than through updateBot: the server
 * validates the path and a rejected folder must not stick in local state. */
function WorkingFolder({ bot }: { bot: Bot }) {
  const { request: api } = useBotEditor();
  const { capabilities } = useDesktopCapabilities();
  const home = capabilities.host.homeDir;
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const canPick = Boolean(window.ogb?.pickFolder);
  const task = bot.tasks?.find((t) => t.threadId === bot.threadId);
  const pinned = task?.cwd; // undefined = not yet, null = legacy home, string = folder
  const pinnedElsewhere = pinned !== undefined && (pinned ?? undefined) !== bot.cwd;

  const save = async (cwd: string | null) => {
    setSaving(true);
    setError(null);
    try {
      await api(`/api/bots/${bot.id}`, { method: "PATCH", body: JSON.stringify({ cwd }) });
      setDraft(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const pick = async () => {
    const chosen = await window.ogb?.pickFolder?.(bot.cwd);
    if (chosen) void save(chosen);
  };

  return (
    <div className="rounded-xl bg-card p-4">
      <div className="text-[15px] font-medium text-ink">Working folder</div>
      <div className="mt-0.5 text-[13px] text-ink-secondary">Where this bot runs its shell and file tools.</div>
      {canPick ? (
        <div className="mt-3 flex items-center gap-2">
          <div className="min-w-0 flex-1 truncate rounded-lg border border-hairline/40 bg-inset px-3 py-2 font-mono text-[12.5px] text-ink" title={bot.cwd}>
            {bot.cwd ? shortPath(bot.cwd, home) : <span className="text-ink-secondary">Private bot workspace</span>}
          </div>
          <button onClick={() => void pick()} disabled={saving} className="flex shrink-0 items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            <FolderOpen size={14} /> Choose…
          </button>
          {bot.cwd && (
            <button onClick={() => void save(null)} disabled={saving} className="shrink-0 rounded-lg px-2 py-2 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50">
              Clear
            </button>
          )}
        </div>
      ) : (
        <form
          className="mt-3 flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            // an emptied field clears the folder — the server wants null
            void save((draft ?? bot.cwd ?? "").trim() || null);
          }}
        >
          <input
            className={cn(inputCls, "font-mono text-[12.5px]")}
            placeholder="Private bot workspace — or an absolute path"
            value={draft ?? bot.cwd ?? ""}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" disabled={saving || draft === null} className="shrink-0 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50">
            Save
          </button>
        </form>
      )}
      {error && <div className="mt-2 text-[12px] text-danger">{error}</div>}
      {pinnedElsewhere && (
        <div className="mt-2 text-[12px] text-ink-secondary">
          New tasks start here. This task is pinned to {pinned ? <span className="font-mono">{shortPath(pinned, home)}</span> : "the home folder"} — start a new task to use the new folder.
        </div>
      )}
    </div>
  );
}

/** Linked repos for this bot's threads; not while the bot is still a draft. */
function BotRepos({ bot }: { bot: Bot }) {
  const { request, draft } = useBotEditor();
  if (draft || window.ogb?.remoteClient?.active) return null;
  return <ParentReposCard kind="bot" target={bot} request={request} />;
}

/** Which app-wide MCP servers this bot mounts. Absent list = all enabled
 * (the pre-existing behavior); the first switch flip writes an explicit
 * list so later additions in Plugins do not silently reach this bot. */
function McpServersCard({ bot, patch }: { bot: Bot; patch: (patch: { mcpServers: string[] | null }) => void }) {
  const { dispatch } = useStore();
  const actions = useReasonActions(bot);
  const { servers: allServers, error, refresh } = useMcpServers();
  // The Private Bot sees only servers marked Personal; company bots never see those.
  const personal = usePersonalConnections().connections.mcpServers;
  const servers = allServers?.filter((server) => personal.includes(server.name) === (bot.personal === true)) ?? allServers;
  const mounted = new Set((servers ? mcpServersForBot(servers, bot.mcpServers) : []).map((server) => server.name));
  const usesAll = bot.mcpServers == null;

  const toggle = (name: string) => {
    if (!servers || bot.busy || error) return;
    const current = usesAll ? servers.filter((server) => server.enabled).map((server) => server.name) : [...(bot.mcpServers ?? [])];
    const next = current.includes(name) ? current.filter((item) => item !== name) : [...current, name];
    patch({ mcpServers: next });
  };
  const openPlugins = () => {
    dispatch({ type: "toggleSettings", open: false });
    dispatch({ type: "toggleAppSettings", open: true, section: "mcpServers" });
  };

  return (
    <div className="rounded-xl bg-card p-4">
      <div className="flex items-center justify-between gap-4">
        <div>
          <div className="text-[15px] font-medium text-ink">{t("connectors.tab.mcp")}</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">
            {t("botAccess.mcpDescription")}
          </div>
        </div>
      </div>
      {error && (
        <div role="alert" className="mt-3 text-[12px] text-danger">
          {t("botAccess.mcpRefreshError")} <button type="button" onClick={() => void refresh()} className="underline">{t("connectors.action.retry")}</button>
        </div>
      )}
      {servers === null ? !error && (
        <div className="mt-3 text-[12px] text-ink-secondary">{t("mcp.loading")}</div>
      ) : servers.length === 0 ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.mcpEmpty")}</div>
      ) : (
        <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
          {servers.map((server) => (
            <div key={server.name} className="flex items-center justify-between gap-3 px-3 py-2">
              <div className="min-w-0 flex-1">
                <div className={cn(FULL_NAME_CLASS, "font-mono text-[12.5px] text-ink")} data-mcp-name>{server.name}</div>
                {!server.enabled ? (
                  <DisabledReason text={t("botAccess.reason.mcpAppOff")} action={actions.mcpPlugins} />
                ) : bot.busy ? (
                  <DisabledReason text={t("botAccess.reason.busy")} />
                ) : error ? (
                  <DisabledReason text={t("botAccess.reason.mcpUnchecked")} />
                ) : null}
              </div>
              <Switch
                checked={mounted.has(server.name)}
                disabled={!server.enabled || !!bot.busy || error}
                aria-label={t("botAccess.mcpAllow", { name: server.name })}
                onClick={() => toggle(server.name)}
                className="disabled:cursor-not-allowed"
              />
            </div>
          ))}
        </div>
      )}
      <div className="mt-3 flex items-center gap-2">
        <button type="button" onClick={openPlugins} className="flex items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover">
          <Plus size={14} /> {t("botAccess.mcpAdd")}
        </button>
        {!usesAll && servers && servers.length > 0 && (
          <button type="button" disabled={!!bot.busy || error} onClick={() => { if (!bot.busy && !error) patch({ mcpServers: null }); }} className="rounded-lg px-2 py-2 text-[13px] text-ink-secondary hover:text-ink disabled:opacity-50">
            {t("botAccess.mcpUseAll")}
          </button>
        )}
      </div>
    </div>
  );
}

export function AccessSection({
  bot,
  derived,
}: {
  bot: Bot;
  derived: ReturnType<typeof useBotSettingsDerived>;
}) {
  const { draft } = useBotEditor();
  const { state, dispatch } = useStore();
  const {
    patch,
    canUseVps,
    canUseAccounts,
    canUseBrowser,
    desktopBrowser,
    browserBlockedOnWindows,
    browserFeature,
    browserAllowed,
    browserEnabled,
    browserSelectable,
    browserDisabledReason,
    localSelectable,
    localDisabledReason,
  } = derived;
  const actions = useReasonActions(bot);
  const browserInstallable = state.config?.browserEngine?.installable === true;
  const [localAutoWarning, setLocalAutoWarning] = useState<string | null>(null);

  const webhooks = state.webhooks.filter((webhook) => webhook.botId === bot.id);
  const alwaysAllow = bot.alwaysAllow ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">Works on</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">
          Where this bot works{bot.computer ? "" : " (currently: auto)"}. Browser is the built-in browser tab only; no desktop.
        </div>
        <div className="mt-3 flex overflow-hidden rounded-lg border border-hairline/40">
          {([
            [null, "Auto"],
            ["cloud", "Cloud"],
            ["vm", "Local VM"],
            ["local", "This computer"],
            ["browser", "Browser"],
            ["off", "Off"],
          ] as const).map(([mode, label], i) => (
            <button
              key={mode ?? "auto"}
              disabled={(mode === "local" && !localSelectable) || (mode === "browser" && !browserSelectable)}
              title={
                mode === "local" && !localSelectable
                  ? localDisabledReason ?? undefined
                  : mode === "browser"
                    ? browserSelectable ? "The built-in browser tab only; no desktop" : browserDisabledReason
                    : mode === "off"
                      ? "No computer and no built-in browser"
                      : undefined
              }
              onClick={() => {
                if ((mode === null && bot.computer === undefined) || mode === bot.computer) return;
                if (mode === "local" && derived.approvalMode === "auto") setLocalAutoWarning(bot.id);
                // a browser-only bot must actually have its browser: flip
                // the per-bot switch on with the destination
                else if (mode === "browser") patch({ computer: mode, browser: true });
                else patch({ computer: mode });
              }}
              className={cn(
                "flex-1 py-1.5 text-[13px] capitalize",
                i > 0 && "border-l border-hairline/40",
                ((mode === "local" && !localSelectable) || (mode === "browser" && !browserSelectable)) && "cursor-not-allowed opacity-40",
                (mode === null ? bot.computer === undefined : bot.computer === mode)
                  ? "bg-control text-ink"
                  : "text-ink-secondary hover:bg-control/60 hover:text-ink",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        {!localSelectable && localDisabledReason && (
          <DisabledReason
            className="mt-2"
            text={t("botAccess.reason.modeUnavailable", { mode: "This computer", reason: sentence(localDisabledReason) })}
            action={localDisabledReason === LOCAL_PROVIDER_UNSUPPORTED_REASON ? actions.changeEngine : null}
          />
        )}
        {!browserSelectable && (
          <DisabledReason
            className="mt-2"
            text={t("botAccess.reason.modeUnavailable", { mode: "Browser", reason: sentence(browserDisabledReason) })}
            action={desktopBrowser && !browserFeature ? actions.experimentalSettings : desktopBrowser && !canUseBrowser ? actions.changeEngine : null}
          />
        )}
        {bot.computer === "off" && (
          <div className="mt-3 rounded-lg bg-inset px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-secondary">
            <span className="font-medium text-ink">Off means no screen.</span>{" "}
            This bot gets no computer and no built-in browser, so it cannot open a web page, click, or type
            anywhere. Its connected apps, MCP servers, files and chat all still work.
          </div>
        )}
        {(!bot.computer || bot.computer === "cloud") && (
          <>
            {!bot.computer && (
              <div className="mt-3 rounded-lg bg-inset px-3 py-2.5 text-[11.5px] leading-relaxed text-ink-secondary">
                <span className="font-medium text-ink">Auto cloud preference.</span>{" "}
                This chooses what Auto may reuse during a task; viewing settings does not create or wake a computer.
              </div>
            )}
            <CloudBackendPicker
              value={bot.cloudBackend ?? "box"}
              vpsSupported={canUseVps}
              boxAvailable={Boolean(state.config?.box.configured)}
              onChange={(backend) => patch({ cloudBackend: backend })}
            />
            {!bot.computer && bot.cloudBackend === "vps" && (
              <div className="mt-3 flex items-center justify-between gap-4 rounded-lg bg-inset px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-[13px] text-ink">Start VPS automatically</div>
                  <div className="mt-0.5 text-[11.5px] text-ink-secondary">
                    Allow Auto to create or wake this bot's managed container when needed.
                  </div>
                </div>
                <Switch
                  checked={Boolean(bot.autoStartVps)}
                  aria-label="Start VPS automatically"
                  onClick={() => patch({ autoStartVps: !bot.autoStartVps })}
                />
              </div>
            )}
          </>
        )}
      </div>

      <WorkingFolder bot={bot} />
      <BotRepos bot={bot} />

      <AccountsCard bot={bot} patch={patch} canUse={canUseAccounts} />

      {!draft && <ClaudeConnectorsCard bot={bot} />}

      <McpServersCard bot={bot} patch={patch} />

      <div className="flex items-center justify-between gap-4 rounded-xl bg-card p-4">
        <div>
          <div className="text-[15px] font-medium text-ink">Browser</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">
            {!desktopBrowser
              ? browserBlockedOnWindows && !browserInstallable
                ? "Not available on this Windows machine yet: install the browser engine with `chibi browser install`."
                : browserUnavailableReason(state.config)
              : bot.computer === "off"
                ? "Works on is set to Off, so this bot has no browser. Pick another destination above to give it one."
                : !browserFeature || (!canUseBrowser && !browserEnabled)
                  ? t("botAccess.browser.description")
                  : !canUseBrowser
                    ? "This bot's current engine cannot use the built-in browser."
                    : browserEnabled
                      ? "This bot has its own browser with its own logins."
                      : "Keep the built-in browser unavailable to this bot."}
          </div>
          {desktopBrowser && bot.computer !== "off" && (!browserFeature ? (
            <DisabledReason className="mt-1" text={t("botAccess.reason.browserAppOff")} action={actions.experimentalSettings} />
          ) : !canUseBrowser && !browserEnabled ? (
            <DisabledReason className="mt-1" text={t("botAccess.reason.engineBrowser")} action={actions.changeEngine} />
          ) : null)}
        </div>
        <Switch
          checked={browserEnabled && bot.computer !== "off"}
          aria-label="Give this bot a built-in browser"
          disabled={
            bot.computer === "off" ||
            (!browserEnabled && ((!desktopBrowser && !browserInstallable) || !browserFeature || !canUseBrowser))
          }
          onClick={() => patch({ browser: !browserAllowed })}
          className="disabled:cursor-not-allowed"
        />
      </div>

      {!draft && <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">Webhooks</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">Inbound triggers wired to this bot.</div>
        {webhooks.length === 0 ? (
          <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">No webhooks for this bot.</div>
        ) : (
          <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {webhooks.map((webhook) => (
              <div key={webhook.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate text-[13px] text-ink">{webhook.name}</span>
                <span
                  className={cn(
                    "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium",
                    webhook.enabled ? "bg-accent/15 text-accent-text" : "bg-control text-ink-secondary",
                  )}
                >
                  {webhook.enabled ? "Active" : "Paused"}
                </span>
                <span className="shrink-0 text-[11.5px] tabular-nums text-ink-secondary">
                  {webhook.deliveryCount} deliveries
                </span>
              </div>
            ))}
          </div>
        )}
      </div>}

      {!draft && <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">Always allowed</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">Tools this bot no longer asks about.</div>
        {alwaysAllow.length === 0 ? (
          <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">Nothing standing yet.</div>
        ) : (
          <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {alwaysAllow.map((entry) => (
              <div key={entry} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-ink">{entry}</span>
                <button
                  type="button"
                  aria-label={`Remove ${entry} from always allowed`}
                  onClick={() => patch({ alwaysAllow: alwaysAllow.filter((key) => key !== entry) })}
                  className="shrink-0 rounded-md px-2 py-1 text-[12px] text-ink-secondary hover:bg-danger/10 hover:text-danger"
                >
                  Remove
                </button>
              </div>
            ))}
          </div>
        )}
      </div>}

      <LocalComputerAutoWarning
        open={localAutoWarning !== null}
        onCancel={() => setLocalAutoWarning(null)}
        onConfirm={() => {
          const target = localAutoWarning;
          setLocalAutoWarning(null);
          if (!target) return;
          dispatch({ type: "updateBot", botId: target, patch: { computer: "local", acknowledgeLocalAuto: true } });
        }}
      />
    </div>
  );
}
