// Permissions: how autonomously this bot acts — the approval level (ask /
// auto / full / custom), review-routine approvals, whether it asks before
// contacting other bots, and whether it holds the section's Chief of Staff
// role. Moved from SettingsPanel.tsx (Chief of Staff ~720-755,
// Ask-before-contacting ~757-776, Approval level ~990-1010, Review routine
// approvals ~1013-1050).
//
// The Auto branch of LocalComputerAutoWarning (choosing Auto while
// bot.computer === "local") and the FullAccessWarning live here with their
// triggers; the Works-on-picker branch (turning computer to "local" while
// already on Auto) stays with AccessSection, next to that picker. The
// warnings remember which bot they were opened for, so a bot switch while
// one is up never applies the choice to the newly selected bot.
import { useEffect, useState } from "react";
import { Crown } from "lucide-react";

import { cn } from "@/lib/cn";
import { godModeEnabled } from "@/lib/feature-flags";
import { useStore, type Bot } from "@/state/store";
import { api } from "@/state/store";
import type { ApprovalMode } from "../../../shared/approval-mode";
import {
  DEFAULT_RELAY_MAX_HOPS,
  DEFAULT_RELAY_WAKE_POLICY,
  MAX_RELAY_MAX_HOPS,
  MIN_RELAY_MAX_HOPS,
  type NexusRelayStatus,
  type RelayWakePolicy,
} from "../../../shared/nexus-relay";
import { ApprovalModeSelector } from "../ApprovalModeSelector";
import { FullAccessWarning } from "../FullAccessWarning";
import { LocalComputerAutoWarning } from "../LocalComputerAutoWarning";
import { Switch } from "../SettingsPrimitives";
import { ManagedTeamsSettings } from "./ManagedTeamsSettings";
import type { useBotSettingsDerived } from "./useBotSettingsDerived";
import { useBotEditor } from "./BotEditorContext";

export function PermissionsSection({
  bot,
  derived,
}: {
  bot: Bot;
  derived: ReturnType<typeof useBotSettingsDerived>;
}) {
  const { patch, engine, canCoordinate, approvalMode, trustedModesAvailable, sectionName, currentChief } = derived;
  const { state, dispatch } = useStore();
  const { draft } = useBotEditor();
  const [localAutoWarning, setLocalAutoWarning] = useState<string | null>(null);
  const [fullAccessTarget, setFullAccessTarget] = useState<string | null>(null);
  const [allThreads, setAllThreads] = useState(true);
  const [relayInstallId, setRelayInstallId] = useState<string | null>(null);
  const [homeInstallDraft, setHomeInstallDraft] = useState(bot.relayHomeInstallId ?? "");

  useEffect(() => {
    setHomeInstallDraft(bot.relayHomeInstallId ?? "");
  }, [bot.id, bot.relayHomeInstallId]);

  useEffect(() => {
    let cancelled = false;
    void api("/api/nexus-relay/status")
      .then((status: NexusRelayStatus) => {
        if (!cancelled && status?.installId) setRelayInstallId(status.installId);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  // What the server says covers this bot, when it says; a bot still being
  // drafted has no such answer yet, so the workspace switch stands in.
  const workspaceGodMode = bot.workModeWorkspaceOverride ?? godModeEnabled(state.config);
  // Chibi, Atomic's built-in orchestrator, always holds General's Chief role.
  const teamChiefEditable = bot.builtin !== "chibi" && Boolean(bot.section?.trim()) && !bot.personal;
  const setApprovalMode = (mode: ApprovalMode) => {
    if (bot.busy || (mode === approvalMode && !workspaceGodMode)) return;
    if (mode === "full") {
      setAllThreads(true);
      setFullAccessTarget(bot.id);
      return;
    }
    if (mode === "auto" && bot.computer === "local") {
      setLocalAutoWarning(bot.id);
      return;
    }
    patch({ approvalMode: mode });
  };

  return (
    <div className="flex flex-col gap-4">
      {teamChiefEditable && <div
        className={cn(
          "rounded-xl border p-4",
          bot.chiefOfStaff ? "border-accent/40 bg-accent/10" : "border-hairline/40 bg-card",
        )}
      >
        <div className="flex items-center gap-3">
          <span
            className={cn(
              "flex size-8 shrink-0 items-center justify-center rounded-lg",
              bot.chiefOfStaff ? "bg-accent text-white" : "bg-control text-ink-secondary",
            )}
          >
            <Crown size={17} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-medium text-ink">Chief of Staff</div>
            <div className="text-[11.5px] text-ink-secondary">One for {sectionName}</div>
          </div>
          <Switch
            checked={Boolean(bot.chiefOfStaff)}
            aria-label="Chief of Staff"
            disabled={!bot.chiefOfStaff && !canCoordinate}
            onClick={() => patch({ chiefOfStaff: !bot.chiefOfStaff })}
            title={!bot.chiefOfStaff && !canCoordinate ? "This engine cannot contact other bots" : undefined}
            className="disabled:cursor-not-allowed"
          />
        </div>
        <div className="mt-3 text-[13px] leading-relaxed text-ink-secondary">
          {bot.chiefOfStaff && !canCoordinate
            ? "This bot still holds the role, but its current provider cannot contact teammates. Choose a provider that supports bot coordination."
            : bot.chiefOfStaff
              ? `This is the primary contact for ${sectionName}. It can create and coordinate specialists in this team, then combine their work into one answer.`
              : !canCoordinate
                ? "Choose a provider that supports bot coordination."
                : currentChief
                  ? `Make this bot the ${sectionName} Chief and hand the role over from ${currentChief.name}.`
                  : `Make this bot the primary contact for the ${sectionName} team.`}
        </div>
      </div>}
      {bot.chiefOfStaff && <div className="rounded-xl border border-hairline/40 bg-card p-4">
        <ManagedTeamsSettings
          key={bot.id + JSON.stringify(bot.managedSections ?? [])}
          name={bot.name} ownTeam={bot.section?.trim() || ""}
          teams={["", ...(state.sections ?? []), ...[...state.bots, ...state.groups].map(member => member.section?.trim() || "")]}
          allowed={bot.managedSections ?? []}
          onSave={managedSections => patch({ managedSections, acknowledgePeerScope: true })}
        />
      </div>}

      <div className="flex items-center justify-between gap-4 rounded-xl bg-card p-4">
        <div>
          <div className="text-[15px] font-medium text-ink">Handles client data</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">
            {bot.clientData !== false
              ? "This bot may see client data, PHI, Captures or SIEM content. Using free may cause data from that session to be trained on by a vendor."
              : "This bot is not marked as handling client data."}
          </div>
        </div>
        <Switch checked={bot.clientData !== false} aria-label="Handles client data" onClick={() => patch({ clientData: bot.clientData === false })} />
      </div>

      <div className="rounded-xl bg-card p-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[15px] font-medium text-ink">Cross-Harness Relay (Nexus)</div>
            <div className="mt-0.5 text-[13px] text-ink-secondary">
              Let bots in other connected AI harnesses message or wake this bot through Nexus. Off by default.
            </div>
          </div>
          <Switch
            checked={Boolean(bot.relayEnabled)}
            aria-label="Cross-Harness Relay"
            onClick={() => patch({ relayEnabled: !bot.relayEnabled })}
          />
        </div>
        {bot.relayEnabled && (
          <div className="mt-4 flex flex-col gap-3 border-t border-hairline/40 pt-3">
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-medium text-ink">Wake policy</div>
                <div className="text-[12px] text-ink-secondary">
                  How inbound relay messages wake this bot.
                </div>
              </div>
              <select
                aria-label="Relay wake policy"
                value={bot.relayWakePolicy ?? DEFAULT_RELAY_WAKE_POLICY}
                onChange={(e) => patch({ relayWakePolicy: e.target.value as RelayWakePolicy })}
                className="rounded-lg border border-hairline/60 bg-control px-2.5 py-1.5 text-[13px] text-ink"
              >
                <option value="ask-first">Ask first</option>
                <option value="queue">Queue only</option>
                <option value="auto-wake">Auto-wake</option>
              </select>
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <div className="text-[13.5px] font-medium text-ink">Max bot-to-bot hops</div>
                <div className="text-[12px] text-ink-secondary">
                  Auto-pause a relay thread after this many consecutive bot hops without human action.
                </div>
              </div>
              <input
                type="number"
                aria-label="Max relay hops"
                min={MIN_RELAY_MAX_HOPS}
                max={MAX_RELAY_MAX_HOPS}
                value={bot.relayMaxHops ?? DEFAULT_RELAY_MAX_HOPS}
                onChange={(e) => {
                  const parsed = Number.parseInt(e.target.value, 10);
                  if (Number.isInteger(parsed) && parsed >= MIN_RELAY_MAX_HOPS && parsed <= MAX_RELAY_MAX_HOPS) {
                    patch({ relayMaxHops: parsed });
                  }
                }}
                className="w-20 rounded-lg border border-hairline/60 bg-control px-2.5 py-1.5 text-right text-[13px] text-ink"
              />
            </div>
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="text-[13.5px] font-medium text-ink">Home install ID (optional)</div>
                {relayInstallId && (
                  <button
                    type="button"
                    className="text-[12px] text-accent hover:underline"
                    onClick={() => {
                      setHomeInstallDraft(relayInstallId);
                      patch({ relayHomeInstallId: relayInstallId });
                    }}
                  >
                    Use this Mac
                  </button>
                )}
              </div>
              <div className="mt-0.5 text-[12px] text-ink-secondary">
                Pin relay polling for this bot to one Mac. This install ID:{" "}
                <code className="font-mono text-[11.5px] text-ink">{relayInstallId ?? "loading…"}</code>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <input
                  type="text"
                  aria-label="Relay home install ID"
                  value={homeInstallDraft}
                  placeholder="Any install (leave blank)"
                  onChange={(e) => setHomeInstallDraft(e.target.value)}
                  onBlur={() => {
                    const trimmed = homeInstallDraft.trim();
                    const next = trimmed.length > 0 ? trimmed : undefined;
                    if (next !== bot.relayHomeInstallId) {
                      patch({ relayHomeInstallId: next });
                    }
                  }}
                  className="min-w-0 flex-1 rounded-lg border border-hairline/60 bg-control px-2.5 py-1.5 font-mono text-[12px] text-ink"
                />
                {bot.relayHomeInstallId && (
                  <button
                    type="button"
                    className="rounded-lg border border-hairline/60 px-2.5 py-1.5 text-[12px] text-ink-secondary hover:text-ink"
                    onClick={() => {
                      setHomeInstallDraft("");
                      patch({ relayHomeInstallId: undefined });
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="rounded-xl bg-card p-4">
        <div className="text-[15px] font-medium text-ink">Approval level</div>
        <div className="mt-0.5 text-[13px] text-ink-secondary">
          {draft ? "Default for the new bot's threads, routines and delegated work." : "Default for new threads, routines and delegated work. When enabling GOD MODE, you can also apply it to every existing thread."}
          {workspaceGodMode && " GOD MODE is on for the whole workspace. Pick another level here and this bot uses that instead."}
        </div>
        <div className="mt-3">
          <ApprovalModeSelector
            approvalMode={bot.approvalMode}
            autoApprove={bot.autoApprove}
            providerName={engine?.displayName ?? bot.name}
            driverKind={engine?.driverKind ?? ""}
            onSelect={setApprovalMode}
            menuDirection="down"
            wide
            disabled={Boolean(bot.busy)}
            trustedModesAvailable={trustedModesAvailable}
            godMode={workspaceGodMode}
            godModeAvailable={state.config?.godMode?.available !== false}
            workspaceOn={godModeEnabled(state.config)}
          />
        </div>
        {!draft && approvalMode === "full" && trustedModesAvailable && <button
          type="button" disabled={Boolean(bot.busy)}
          className="mt-3 text-[13px] text-accent hover:underline disabled:opacity-40"
          onClick={() => { setAllThreads(true); setFullAccessTarget(bot.id); }}
        >Apply GOD MODE to all threads</button>}
      </div>

      <LocalComputerAutoWarning
        open={localAutoWarning !== null}
        onCancel={() => setLocalAutoWarning(null)}
        onConfirm={() => {
          const target = localAutoWarning;
          setLocalAutoWarning(null);
          if (!target) return;
          dispatch({ type: "updateBot", botId: target, patch: { approvalMode: "auto", acknowledgeLocalAuto: true } });
        }}
      />
      <FullAccessWarning
        open={fullAccessTarget !== null}
        allThreads={allThreads}
        onAllThreadsChange={draft ? undefined : setAllThreads}
        onCancel={() => setFullAccessTarget(null)}
        onConfirm={() => {
          const target = fullAccessTarget;
          setFullAccessTarget(null);
          if (!target) return;
          dispatch({ type: "updateBot", botId: target, patch: { approvalMode: "full", confirmFullAccess: true, applyToAllThreads: allThreads } });
        }}
      />
    </div>
  );
}
