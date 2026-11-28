import { useCallback, useEffect, useRef, useState } from "react";
import { Menu } from "lucide-react";
import { StoreProvider, useStore } from "@/state/store";
import { useWelcomeViewer, WelcomeGate } from "@/components/onboarding/WelcomeGate";
import { adjacentBot } from "@/lib/bot-cycle";
import { spotlightsQuiet } from "@/lib/onboarding";
import { FirstConversationTour } from "@/components/onboarding/FirstConversationTour";
import { GuidedTour } from "@/components/onboarding/GuidedTour";
import { ThreadRefsProvider } from "@/components/ThreadRefs";
import { Sidebar } from "@/components/Sidebar";
import { ChatView } from "@/components/ChatView";
import { WatchAlongView, watchTask } from "@/components/watch/WatchAlongView";
import { TeamRoomsPage } from "@/components/TeamRoomsPage";
import { GroupView } from "@/components/GroupView";
import { BotSettingsDialog } from "@/components/BotSettingsDialog";
import { RemoteAgentSettingsPanel } from "@/components/RemoteAgentSettingsPanel";
import { NewBotDialog } from "@/components/NewBotDialog";
import { BotInterviewDialog } from "@/components/BotInterview";
import { PluginsPanel } from "@/components/PluginsPanel";
import { ComputerPanel } from "@/components/ComputerPanel";
import { RemoteDesktopPanel } from "@/components/remote-desktop-panel";
import { InspectorPanel } from "@/components/InspectorPanel";
import { SettingsModal } from "@/components/SettingsModal";
import { WorktreeCleanupPrompt } from "@/components/Repos";
import { WorkspaceBackupRecovery } from "@/components/WorkspaceBackupSettings";
import { UpdateBanner } from "@/components/UpdateBanner";
import { WhatsNewDialog } from "@/components/WhatsNewDialog";
import { FeedbackDialog } from "@/components/FeedbackDialog";
import { PayPerUseNotice } from "@/components/PayPerUseNotice";
import { PrimaryBotIntro } from "@/components/PrimaryBotIntro";
import { NexusImportOffer } from "@/components/NexusImportOffer";
import { DesktopCapabilitiesProvider, useDesktopCapabilities } from "@/components/DesktopCapabilities";
import { WindowCaptionButtons } from "@/components/WindowCaptionButtons";
import { RoutinesPage } from "@/components/RoutinesPage";
import { NoEngines } from "@/components/NoEngines";
import { CommandPalette } from "@/components/CommandPalette";
import { WatchVideoDialog } from "@/components/watch/WatchVideoDialog";
import { KeyboardShortcutsModal } from "@/components/KeyboardShortcutsModal";
import { LocalVmWorkspace } from "@/components/LocalVmWorkspace";
import { TeamMapPage } from "@/components/TeamMapPage";
import { BoardPage } from "@/components/BoardPage";
import { BrainDumpPage } from "@/components/BrainDumpPage";
import { StartingScreen } from "@/components/StartingScreen";
import { setLocale } from "@/lib/i18n";
import { syncDictationStrings } from "@/lib/system-dictation";
import { defaultLandingBot } from "@/lib/default-bot";
import { shouldOpenKeyboardShortcuts, shouldOpenSettings } from "@/lib/keyboard-shortcuts";
import { APP_ZOOM_KEY, SETTINGS_ZOOM_EVENT, applyMenuZoom, readZoom } from "@/lib/zoom";
import { openBotAction } from "@/lib/open-bot";

function Shell() {
  const { state, dispatch } = useStore();
  const { capabilities } = useDesktopCapabilities();
  const unreadCount =
    state.bots.filter((bot) => !bot.hidden && bot.unread).length +
    state.groups.filter((group) => group.unread).length;
  const remoteClient = window.ogb?.remoteClient?.active === true;
  useEffect(() => {
    if (!window.ogb?.environments) return;
    const open = (computerId?: string | null) => {
      if (computerId) {
        const target = new URL(window.location.href);
        target.searchParams.set("share-computer", computerId);
        window.history.replaceState(null, "", `${target.pathname}${target.search}${target.hash}`);
      }
      dispatch({ type: "toggleAppSettings", open: true, section: "desktopWorkspaces" });
    };
    const url = new URL(window.location.href);
    const requestedSettings = url.searchParams.get("desktop-settings");
    if (requestedSettings === "workspaces" || (requestedSettings === "organization" && window.ogb.organization && !remoteClient)) {
      url.searchParams.delete("desktop-settings");
      window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      if (requestedSettings === "organization") dispatch({ type: "toggleAppSettings", open: true, section: "organization" });
      else open();
    }
    return window.ogb.environments.onOpenSettings?.(open);
  }, [dispatch]);
  // Mobile-only drawer state. Above md, none of these properties are emitted
  // at all — Sidebar scopes every mobile class with max-md: rather than
  // cancelling them with md:, which would still emit a translate value and
  // turn the aside into a containing block for its fixed descendants (see
  // Sidebar.tsx's className comment).
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Apply the configured UI language the moment config arrives or changes;
  // "" follows the system. The epoch bump re-renders extracted strings —
  // t() reads a module variable, so React needs this nudge.
  const language = state.config?.language ?? "";
  const [, setLocaleEpoch] = useState(0);
  useEffect(() => {
    setLocale(language || globalThis.navigator?.language);
    setLocaleEpoch((epoch) => epoch + 1);
    // the system-wide dictation helper shows its lines in this language too
    syncDictationStrings();
  }, [language]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [localVmWorkspaceBotId, setLocalVmWorkspaceBotId] = useState<string | null>(null);
  // the Browser tab, expanded into the main column (the small preview in
  // the panel hands off to this and back)
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const previousViewRef = useRef(state.activeView);
  const calendarOriginRef = useRef<"chat" | "team-map" | "team-rooms" | "board" | "brain-dump">("chat");
  const group = state.groups.find((g) => g.id === state.selectedId);
  const bot = group ? undefined : (state.bots.find((b) => b.id === state.selectedId) ?? defaultLandingBot(state.bots));
  const calendarFocus = state.activeView === "routines";

  // Nothing on this machine can run a bot. A missing cloud login does not
  // count — that CLI can still host a local model. Wait for the first
  // /api/instances response before deciding: an empty list means "not asked
  // yet", and flashing the setup screen at every launch would be worse.
  const noEngines =
    state.connected &&
    state.instances.length > 0 &&
    !state.instances.some((i) => i.snapshot.state === "available");

  // App-wide shortcuts: ⌘, settings · ⌘N new bot · ⌘1–9 jump to bot · ⌘⇧[ / ⌘⇧] prev/next · ⌘/ or ? shortcuts cheat sheet.
  // Kept deliberately small; every panel already closes on Esc.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || state.shortcutsOpen) return;
      if (shouldOpenKeyboardShortcuts(e)) {
        e.preventDefault();
        dispatch({ type: "toggleShortcuts", open: true });
        return;
      }
      if (shouldOpenSettings(e)) {
        e.preventDefault();
        dispatch({ type: "toggleAppSettings", open: true });
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const bots = state.bots.filter((b) => !b.hidden);
      if (e.key === "n" && !e.shiftKey) {
        // The power-user shortcut opens the full editor; every button that
        // says + New bot opens the interview (src/lib/open-new-bot.ts).
        e.preventDefault();
        dispatch({ type: "toggleNewBot", open: true });
      } else if (/^[1-9]$/.test(e.key)) {
        const target = bots[Number(e.key) - 1];
        if (target) {
          e.preventDefault();
          dispatch(openBotAction(target));
        }
      } else if (e.shiftKey && (e.key === "[" || e.key === "]")) {
        const idx = bots.findIndex((b) => b.id === state.selectedId);
        const next = adjacentBot(bots, idx, e.key === "]" ? 1 : -1);
        if (next) {
          e.preventDefault();
          dispatch(openBotAction(next));
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.bots, state.selectedId, state.shortcutsOpen, dispatch]);

  useEffect(() => {
    window.ogb?.setUnreadCount?.(unreadCount);
  }, [unreadCount]);

  // Picking a conversation closes the drawer: on a phone the chat is what you
  // asked for, and leaving the list up would hide it. Watching activeView too
  // catches re-selecting the bot that is already current from another view —
  // the reducer switches the view without changing selectedId. pluginsOpen
  // and settingsOpen cover the same idea from a different trigger: close the
  // drawer whenever an action opens something over the chat.
  useEffect(() => {
    setDrawerOpen(false);
  }, [state.selectedId, bot?.threadId, group?.threadId, state.activeView, state.pluginsOpen, state.settingsOpen]);

  useEffect(() => {
    if (state.activeView === "routines" && previousViewRef.current !== "routines") {
      calendarOriginRef.current = previousViewRef.current;
    }
    previousViewRef.current = state.activeView;
  }, [state.activeView]);

  useEffect(() => {
    if (
      localVmWorkspaceBotId &&
      (state.activeView !== "chat" || state.selectedId !== localVmWorkspaceBotId)
    ) {
      setLocalVmWorkspaceBotId(null);
    }
  }, [localVmWorkspaceBotId, state.activeView, state.selectedId]);

  const openLocalVmWorkspace = (botId: string) => {
    dispatch({ type: "toggleComputer", open: false });
    setLocalVmWorkspaceBotId(botId);
  };

  const openComputerFromWorkspace = (botId: string) => {
    setLocalVmWorkspaceBotId(null);
    dispatch({ type: "select", id: botId });
    dispatch({ type: "toggleComputer", open: true });
  };

  // A Team Room invite link opened from outside the app.
  useEffect(() => window.ogb?.onTeamRoomJoin?.((link) => dispatch({ type: "showTeamRooms", joinLink: link })), [dispatch]);

  const closeCalendar = useCallback(() => {
    const origin = calendarOriginRef.current;
    if (origin === "chat") dispatch({ type: "select", id: state.selectedId });
    else dispatch({ type: ({ "team-map": "showTeamMap", "team-rooms": "showTeamRooms", board: "showBoard", "brain-dump": "showBrainDump" } as const)[origin] });
  }, [dispatch, state.selectedId]);
  const openCalendarRoom = useCallback((id: string) => {
    dispatch({ type: "select", id });
  }, [dispatch]);

  const nativeViewOverlayOpen =
    drawerOpen ||
    paletteOpen ||
    state.settingsOpen ||
    state.computerOpen ||
    state.inspectorOpen ||
    state.appSettingsOpen ||
    state.pluginsOpen;

  // View menu zoom: Settings-scoped while the dialog is open, else the whole
  // page (main owns the real page zoom; the persisted level re-applies here).
  useEffect(() => {
    const zoom = window.ogb?.zoom;
    if (!zoom) return;
    zoom.setApp(readZoom(APP_ZOOM_KEY));
    return zoom.onMenu((direction) => applyMenuZoom(direction, state.appSettingsOpen, {
      settings: () => window.dispatchEvent(new Event(SETTINGS_ZOOM_EVENT)),
      app: zoom.setApp,
    }));
  }, [state.appSettingsOpen]);

  // The macOS app menu's Preferences… item lives in the desktop shell, so the
  // shell signals the request over the bridge (Cmd+, accelerates the item).
  // Local-shell only: remote server pages never receive the channel, and ogb
  // is absent in the browser.
  useEffect(() => {
    return window.ogb?.onOpenAppSettings?.(section => dispatch({ type: "toggleAppSettings", open: true,
      ...(!remoteClient && (section === "clipboard" || (section === "organization" && window.ogb?.organization)) ? { section } : {}) }));
  }, [dispatch]);

  // The viewer outlives ComputerPanel and can target any bot, so release control
  // here (always mounted) when a bot's viewer closes. release() is idempotent.
  useEffect(() => {
    return window.ogb?.desktopViewer?.onState((viewer) => {
      if (viewer.open || !viewer.contextId) return;
      const botId = viewer.contextId;
      void fetch(`/api/bots/${botId}/computer/control`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "release" }),
      })
        .then((res) => (res.ok ? res.json() : null))
        .then((snap) => {
          if (snap) dispatch({ type: "computerControl", botId, held: snap.held === true, helpReason: snap.helpReason ?? null });
        })
        .catch(() => {});
      void fetch(`/api/bots/${botId}/computer/viewer-close`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }).catch(() => {});
    });
  }, [dispatch]);

  return (
    <div className="flex h-full flex-col">
      {/* fixed-position popup, bottom-left — outside the layout flow */}
      <UpdateBanner />
      <WhatsNewDialog />
      {/* Help > Send Feedback and every other feedback entry point */}
      <FeedbackDialog />
      {/* fixed-position card, bottom-right: the one engines-and-billing notice */}
      <PayPerUseNotice />
      {/* once per install: Chibi is the Primary Bot */}
      <PrimaryBotIntro />
      {/* once per person: copy this computer's memories into Nexus, after a sign-in check */}
      <NexusImportOffer />
      <div className="relative flex min-h-0 flex-1">
      {!calendarFocus && <button
        type="button"
        ref={menuButtonRef}
        aria-label="Open bot list"
        aria-expanded={drawerOpen}
        onClick={() => setDrawerOpen(true)}
        className="absolute left-3 top-3 z-30 rounded-md p-1.5 text-ink-secondary hover:bg-raised hover:text-ink md:hidden"
      >
        <Menu size={18} />
      </button>}
      {drawerOpen && !calendarFocus && (
        <div
          aria-hidden
          onMouseDown={(e) => e.target === e.currentTarget && setDrawerOpen(false)}
          className="absolute inset-0 z-30 bg-black/50 md:hidden"
        />
      )}
      {!calendarFocus && <Sidebar
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          menuButtonRef.current?.focus();
        }}
      />}
      {state.activeView === "team-map" ? (
        <TeamMapPage />
      ) : state.activeView === "board" ? (
        <BoardPage />
      ) : state.activeView === "brain-dump" ? (<BrainDumpPage />
      ) : state.activeView === "team-rooms" ? (
        <TeamRoomsPage />
      ) : state.activeView === "routines" ? (
        <RoutinesPage onBack={closeCalendar} onOpenRoom={openCalendarRoom} />
      ) : !remoteClient && localVmWorkspaceBotId ? (
        <LocalVmWorkspace
          primaryBotId={localVmWorkspaceBotId}
          overlayOpen={nativeViewOverlayOpen}
          onClose={() => setLocalVmWorkspaceBotId(null)}
          onOpenComputer={openComputerFromWorkspace}
        />
      ) : noEngines ? (
        <NoEngines />
      ) : group ? (
        <GroupView key={group.id} group={group} />
      ) : bot ? (
        watchTask(bot) ? <WatchAlongView bot={bot} /> : <ChatView bot={bot} />
      ) : (
        <StartingScreen connected={state.connected} devHint={import.meta.env.DEV} />
      )}
      {/* The panels below are siblings, so their keys must differ even
          though each is remounted per bot. Two siblings keyed `bot.id`
          collide in React's keyed reconciliation whenever both are open
          (Computer panel, then the usage chip): every re-render mounts a
          fresh settings panel and never removes the previous one, so the
          panels pile up and Close stops working. */}
      {state.settingsOpen && bot && (
        remoteClient
          ? <RemoteAgentSettingsPanel bot={bot} />
          : <BotSettingsDialog key={`settings:${bot.id}`} bot={bot} />
      )}
      {state.computerOpen && bot && (
        remoteClient ? (
          <RemoteDesktopPanel key={`computer:${bot.id}`} bot={bot} />
        ) : (
          <ComputerPanel
            key={`computer:${bot.id}`}
            bot={bot}
            onOpenVmWorkspace={openLocalVmWorkspace}
          />
        )
      )}
      {!remoteClient && state.inspectorOpen && bot && <InspectorPanel key={bot.threadId} bot={bot} />}
      {state.appSettingsOpen && <SettingsModal />}
      <WorktreeCleanupPrompt />
      {state.pluginsOpen && <PluginsPanel />}
      {state.newBotOpen && <NewBotDialog />}
      {state.botInterview && <BotInterviewDialog launch={state.botInterview} onClose={() => dispatch({ type: "closeBotInterview" })} />}
      {state.shortcutsOpen && (
        <KeyboardShortcutsModal
          open={state.shortcutsOpen}
          onClose={() => dispatch({ type: "toggleShortcuts", open: false })}
        />
      )}
      {/* mounted after the modals: same z-50 tier, so DOM order keeps the
          palette on top when one of them is open underneath */}
      <CommandPalette onOpenChange={setPaletteOpen} />
      <WatchVideoDialog />
      </div>
      {/* Renderer-drawn caption buttons for the overlay-less frameless
          Windows window. Deliberately the LAST child of the shell: Blink
          resolves -webkit-app-region in DOM-walk order, so these no-drag
          buttons must come after every drag-region header to actually
          subtract from it — earlier placement let the header's drag region
          swallow the buttons (dead clicks, no hover). z-40 keeps true
          modals (z-50, later in DOM) painting above the buttons. */}
      <WindowCaptionButtons
        visible={capabilities.windowChrome === "win-caption" && Boolean(window.ogb?.windowControls)}
      />
    </div>
  );
}

function Application() {
  const viewer = useWelcomeViewer();
  return (
    <DesktopCapabilitiesProvider>
      <StoreProvider>
        <ThreadRefsProvider>
          <Shell />
        </ThreadRefsProvider>
        <WelcomeGate viewer={viewer} />
        <GuidedTour />
        <FirstConversationTour quiet={spotlightsQuiet(viewer)} />
      </StoreProvider>
    </DesktopCapabilitiesProvider>
  );
}

export default function App() {
  return <WorkspaceBackupRecovery><Application /></WorkspaceBackupRecovery>;
}
