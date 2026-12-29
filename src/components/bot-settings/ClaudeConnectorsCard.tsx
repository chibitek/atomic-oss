// Access > "Connected via Claude": the claude.ai connectors of the Claude
// account this bot runs on (claude.ai > Settings > Connectors), read live
// from that engine's own `claude mcp list` (#165), each with a "Connected
// via Claude" badge and this bot's own On/Off. A bot on any other engine
// shows none, with a note saying why.
import { ExternalLink, RefreshCw } from "lucide-react";

import type { Bot } from "@/state/store";
import { t } from "@/lib/i18n";
import { toggledOff, useBotClaudeConnectors } from "@/lib/subscription-bots";
import { CLAUDE_CONNECTORS_URL } from "../../../shared/claude-connectors";
import { ClaudeMark } from "../ProviderIcons";
import { Switch } from "../SettingsPrimitives";
import { cn, FULL_NAME_CLASS } from "@/lib/cn";

/** A muted line under a row or switch saying why it is as it is. */
function Reason({ text, className }: { text: string; className?: string }) {
  return <p data-disabled-reason="" className={`text-[11.5px] leading-snug text-ink-secondary ${className ?? ""}`}>{text}</p>;
}

export function ConnectedViaClaudeBadge() {
  return (
    <span
      data-connected-via-claude
      className="inline-flex shrink-0 items-center gap-1 rounded-full bg-inset px-1.5 py-px text-[10.5px] font-medium leading-4 text-ink-secondary"
    >
      <ClaudeMark size={10} />
      {t("botAccess.claude.badge")}
    </span>
  );
}

export function ClaudeConnectorsCard({ bot }: { bot: Bot }) {
  const { view, error, refresh, save } = useBotClaudeConnectors(bot.id, bot.modelSelection.instanceId);
  const openClaude = () => window.open(CLAUDE_CONNECTORS_URL, "_blank", "noopener,noreferrer");

  return (
    <div className="rounded-xl bg-card p-4" data-claude-connectors>
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <div className="text-[15px] font-medium text-ink">{t("botAccess.claude.title")}</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">
            {view?.engine === "claude" && view.accountLabel
              ? t("botAccess.claude.descriptionAccount", { account: view.accountLabel })
              : t("botAccess.claude.description")}
          </div>
        </div>
        {view?.engine === "claude" && (
          <Switch
            checked={view.enabled}
            disabled={view.restricted || view.appWide}
            aria-label={t("botAccess.claude.allow")}
            onClick={() => void save({ enabled: !view.enabled })}
            className="disabled:cursor-not-allowed"
          />
        )}
      </div>
      {error && <div role="alert" className="mt-3 text-[12px] text-danger">{error}</div>}
      {view === null ? !error && (
        <div className="mt-3 text-[12px] text-ink-secondary">{t("botAccess.claude.loading")}</div>
      ) : view.engine === "other" ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.claude.otherEngine")}</div>
      ) : view.engine === "api-key" ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.claude.apiKey")}</div>
      ) : view.restricted ? (
        <Reason className="mt-2" text={t("botAccess.claude.restricted")} />
      ) : view.state === "signed-out" ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.claude.signedOut")}</div>
      ) : view.state === "error" ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.claude.error")}</div>
      ) : view.connectors.length === 0 ? (
        <div className="mt-3 rounded-lg bg-inset px-3 py-2 text-[12px] text-ink-secondary">{t("botAccess.claude.empty")}</div>
      ) : (
        <>
          {view.appWide && <Reason className="mt-2" text={t("botAccess.claude.appWide")} />}
          <div className="mt-3 divide-y divide-hairline/40 overflow-hidden rounded-lg border border-hairline/40">
            {view.connectors.map((connector) => (
              <div key={connector.name} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                    <span className={cn(FULL_NAME_CLASS, "text-[13px] text-ink")} data-mcp-name>{connector.name}</span>
                    <ConnectedViaClaudeBadge />
                  </div>
                  {connector.state !== "connected" && (
                    <Reason text={connector.state === "needs-auth" ? t("botAccess.claude.needsAuth") : t("botAccess.claude.failed")} />
                  )}
                </div>
                <Switch
                  checked={view.enabled && connector.on}
                  disabled={!view.enabled}
                  aria-label={t("botAccess.claude.allowOne", { name: connector.name })}
                  onClick={() => void save({ off: toggledOff(view, connector.name) })}
                  className="disabled:cursor-not-allowed"
                />
              </div>
            ))}
          </div>
        </>
      )}
      {view?.engine === "claude" && !view.restricted && (
        <div className="mt-3 flex items-center gap-2">
          <button type="button" onClick={openClaude} className="flex items-center gap-1.5 rounded-lg bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover">
            <ExternalLink size={14} /> {t("botAccess.claude.manage")}
          </button>
          <button type="button" onClick={() => void refresh()} className="flex items-center gap-1.5 rounded-lg px-2 py-2 text-[13px] text-ink-secondary hover:text-ink">
            <RefreshCw size={13} /> {t("botAccess.claude.refresh")}
          </button>
        </div>
      )}
    </div>
  );
}
