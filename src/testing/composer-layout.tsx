// The real composer over a fabricated store: every state of its row (idle,
// working, full access on or off, a goal running, a locale, an attachment) is
// a query parameter, so layout is checked without a server or a running turn.
// Sends are recorded on window.__sent, and every other action the composer
// dispatches on window.__actions, instead of reaching a server.
import { createRoot } from "react-dom/client";
import { Composer } from "../components/Composer";
import { DesktopCapabilitiesProvider, useDesktopCapabilities } from "../components/DesktopCapabilities";
import { BotEditorStore, initialState, type AppState, type Bot, type InstanceInfo, type Message } from "../state/store";
import { setLocale } from "../lib/i18n";
import { applySkin, SKIN_IDS, type SkinId } from "../lib/skins";
import { appendDraftAttachments, restoreComposerDraft } from "../lib/drafts";
import type { ApprovalMode } from "../../shared/approval-mode";
import "../styles.css";

const query = new URLSearchParams(location.search);
const flag = (name: string) => query.get(name) === "1";
const mode = (query.get("mode") ?? "ask") as ApprovalMode;
const busy = flag("busy");
/** A goal open in this conversation: goal=turns|timed, with goalstatus=paused|limit-reached|… */
const goal = query.get("goal");
const goalStatus = (query.get("goalstatus") ?? "working") as NonNullable<Message["goalRun"]>["status"];
const now = Date.now();
const goalMessages: Message[] = goal === "turns" || goal === "timed" ? [{
  id: "fixture-goal", role: "bot", kind: "goal.run", at: now,
  goalRun: {
    runId: "fixture-goal-run", goal: "Move the billing export to the new report service and keep every existing test passing",
    status: goalStatus, coordinatorBotId: "fixture-bot", coordinatorName: "Beacon Engineering",
    turnCount: 2, maxTurns: goal === "timed" ? 1000 : 20, startedAt: now - 754_000,
    ...(goal === "timed" ? { godMode: { endsAt: now + (3600 + 42 * 60 + 9) * 1000, attempts: 1, log: [
      { at: now - 600_000, stop: "tool-permission", action: "approved", detail: "Ran the test suite" },
      { at: now - 120_000, stop: "turn-ended", action: "continued", detail: "Started the next attempt" },
    ] } } : {}),
  },
}] : [];

setLocale(query.get("locale") ?? "en");
// skin=light is Atelier, the default is Midnight; any other skin goes by its id.
const skin = query.get("skin") === "light" ? "atelier" : query.get("skin");
applySkin(SKIN_IDS.includes(skin as SkinId) ? skin as SkinId : "midnight");

// engine=atomic: an engine with no full access level of its own, which only
// the workspace GOD MODE switch covers.
const atomicEngine = query.get("engine") === "atomic";
// trusted=1: the packaged desktop app on the computer running the workspace,
// the one client that may grant GOD MODE. The bridge only records the call.
if (flag("trusted")) {
  const off = { available: false, reasonCode: "unavailable" };
  const packaged = {
    host: { platform: "darwin", label: "Mac", session: "unknown", packaged: true }, windowChrome: "native",
    screenPreview: { ...off, interaction: "none" }, dictation: { ...off, engine: "none", onDevice: false },
    localComputer: { ...off, support: "unsupported", enabled: false, status: "unavailable" },
  };
  (window as unknown as { ogb: unknown }).ogb = {
    approvals: { setMode: async () => ({}) },
    getCapabilities: async () => packaged,
  };
}

const instance = {
  instanceId: "claude", driverKind: atomicEngine ? "atomicEngine" : "claudeAgent", displayName: atomicEngine ? "Atomic Engine" : "Claude",
  snapshot: { state: "available" }, models: { default: "claude-sonnet-5", options: [] },
  capabilities: { queueing: flag("steer"), computerMcp: true },
} as unknown as InstanceInfo;

const bot = {
  id: "fixture-bot", threadId: "fixture-thread", name: query.get("name") ?? "Beacon Engineering",
  title: "", description: "", notifications: true, color: "blue", unread: false,
  busy, activity: busy ? "working" : "idle", messages: goalMessages, tasks: [],
  modelSelection: { instanceId: instance.instanceId, model: "claude-sonnet-5" },
  // god=1: full access is on for this thread. workspace=1: it is the workspace
  // GOD MODE switch that turned it on, which is also what a timed run needs.
  approvalMode: mode, workMode: flag("god") ? "full" : mode, workModeWorkspaceOverride: flag("god") && flag("workspace"), computer: "local",
} as unknown as Bot;

const draftId = `bot:${bot.id}:${bot.threadId}`;
restoreComposerDraft(draftId, { text: query.get("text") ?? "", attachments: [] });
if (flag("attach")) appendDraftAttachments(draftId, [{ kind: "file", id: "fixture-file", name: "quarterly-report.pdf", path: "/fixture/quarterly-report.pdf", size: 48_213 }]);

const state: AppState = {
  ...initialState, bots: [bot], instances: [instance], selectedId: bot.id, connected: true,
  // shared=1: a shared workspace, where GOD MODE cannot be turned on at all.
  config: { godMode: { enabled: flag("workspace"), available: !flag("shared") } } as AppState["config"],
};
const sent: Array<{ type: string; text?: string }> = [];
const actions: unknown[] = [];
Object.assign(window, { __sent: sent, __actions: actions });
const dispatch = (action: { type: string; text?: string; onError?: () => void }) => {
  if (action.type !== "send") { actions.push(JSON.parse(JSON.stringify(action))); return; }
  sent.push({ type: action.type, text: action.text });
  // refuse=1: the server turns the send down, as it does for a goal it cannot start.
  if (flag("refuse")) setTimeout(() => action.onError?.(), 50);
};
const store = { state, dispatch, flushBotPatches: async () => {} } as never;

/** data-ready turns "true" once the composer knows which client it is in. */
function Column() {
  const { ready } = useDesktopCapabilities();
  return (
    <div data-testid="composer-column" data-ready={ready} style={{ width: Number(query.get("width") ?? 720) }}>
      <Composer bot={bot} />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <DesktopCapabilitiesProvider>
    <BotEditorStore value={store}>
      <div className="flex h-dvh flex-col justify-end bg-app text-ink">
        <Column />
      </div>
    </BotEditorStore>
  </DesktopCapabilitiesProvider>,
);
