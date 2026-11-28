// Decides what first run looks like for whoever opened the app. The desktop
// app's own window is the owner of its own server and gets the welcome flow
// exactly as before, without waiting on anything new. Any other page (a
// browser, or a hosted workspace the desktop app opened with its reduced
// bridge) asks its server who it is first. A hosted workspace's admin gets
// the hosted beats and a hosted member a quiet note. A session that cannot
// save the workspace config is never shown a tour it could not finish.
import { useEffect, useState } from "react";
import { emailGateDone } from "@/lib/welcome-gate";
import { landingChief } from "@/lib/default-bot";
import { hostedMember, LOCAL_VIEWER, welcomeDue, welcomeViewer, type BeatId, type WelcomeViewer } from "@/lib/onboarding";
import { api, useStore } from "@/state/store";
import { readProgress, welcomeMode } from "@/lib/setup-wizard";
import { FinishSetupCard } from "../setup/FinishSetupCard";
import { requiredSignInPending, useManagedSetup } from "../setup/managed";
import { SetupWizard } from "../setup/SetupWizard";
import { SharedWorkspaceHint } from "./SharedWorkspaceHint";
import { WelcomeFlow } from "./WelcomeFlow";

/** Only the desktop app's own pages get the full bridge; `remoteClient` is
 * part of it. A remote page the desktop app loads (Server → Connect hosted
 * workspace…) gets a reduced, still truthy `window.ogb` without it, and is
 * no more the owner than a browser is. */
export function localDesktopPage(): boolean {
  return window.ogb?.remoteClient !== undefined;
}

/** This desktop app's OS ("darwin", "win32", "linux"), or undefined on any
 * other page: the setup wizard leaves out what does not apply there. */
export function desktopPlatform(): string | undefined {
  return localDesktopPage() ? window.ogb?.platform : undefined;
}

/** Null while the answer is on its way. The desktop app's own page knows at
 * once: its own server's owner, or a remote client, which never gets a
 * first-run surface anyway. A failed answer keeps the old behaviour. */
export function useWelcomeViewer(): WelcomeViewer | null {
  const local = localDesktopPage();
  const [viewer, setViewer] = useState<WelcomeViewer | null>(local ? LOCAL_VIEWER : null);
  useEffect(() => {
    if (local) return;
    let active = true;
    void api("/api/auth/session", { timeoutMs: 10_000 })
      .then((session) => {
        if (active) setViewer(welcomeViewer(session));
      })
      .catch(() => {
        if (active) setViewer(LOCAL_VIEWER);
      });
    return () => {
      active = false;
    };
  }, [local]);
  return viewer;
}

/** Opens the welcome flow on a fresh workspace (the server's onboarding
 * record says so) or on request from Settings. The decision waits for the
 * config to arrive, so a returning user never sees the tour flash. */
export function WelcomeGate({ viewer }: { viewer: WelcomeViewer | null }) {
  const { state, dispatch } = useStore();
  const [dismissed, setDismissed] = useState(false);
  // Set when the engines beat's organisation row opened Settings, so closing
  // Settings brings the person back to that beat rather than the greeting.
  const [resumeAt, setResumeAt] = useState<BeatId | undefined>(undefined);
  const remoteClient = window.ogb?.remoteClient?.active === true;
  const managed = useManagedSetup();
  if (!viewer) return null;
  // Only a hosted workspace is a team's by definition. Elsewhere a session
  // without admin scope is often the owner's own phone or browser, so it
  // gets no new note: the tour it cannot save simply does not open itself.
  if (hostedMember(viewer)) {
    return remoteClient ? null : (
      <SharedWorkspaceHint
        replay={state.welcomeOpen}
        onClose={() => {
          if (state.welcomeOpen) dispatch({ type: "toggleWelcome", open: false });
        }}
      />
    );
  }
  const due =
    !dismissed &&
    welcomeDue(state.config, {
      remoteClient,
      legacyDone: emailGateDone(),
      hosted: viewer.hosted,
      canSave: viewer.canSave,
    });
  // Explicit desktop connection Settings need no local provider onboarding.
  // Organisation remains optional; closing Settings resumes the normal tour.
  if (state.appSettingsOpen && ["desktopWorkspaces", "organization"].includes(state.appSettingsSection)) return null;
  const bot = landingChief(state.bots) ?? state.bots.find((b) => !b.hidden) ?? null;
  // A hosted team workspace keeps its short welcome (a greeting, then the
  // bot): its organisation assigns the models, nothing installs here.
  if (viewer.hosted) {
    if (!state.welcomeOpen && !due) return null;
    const replay = state.welcomeOpen && !due;
    return (
      <WelcomeFlow
        bot={bot}
        replay={replay}
        hosted
        initialBeat={resumeAt}
        onOpenOrganisation={() => {
          setResumeAt("engines");
          dispatch({ type: "toggleAppSettings", open: true, section: "organization" });
        }}
        onDone={() => {
          setDismissed(true);
          setResumeAt(undefined);
          dispatch({ type: "toggleWelcome", open: false });
          if (!replay) dispatch({ type: "toggleTour", open: true });
        }}
      />
    );
  }
  // This computer: a brand-new install gets the setup wizard; someone who
  // already finished the old welcome (or chose Finish later) gets a gentle
  // card that opens it. Settings → Setup reopens it on any step.
  // Wait for the organisation's profile: a required company sign-in must
  // never flash past, and it opens the wizard for everyone who has not done it.
  if (!managed) return null;
  const required = !dismissed && !remoteClient && viewer.canSave && state.config !== null && requiredSignInPending(managed, readProgress(state.config?.onboarding).steps);
  const mode = required ? "wizard" : welcomeMode(due, state.config?.onboarding);
  const chibi = state.bots.find((b) => b.builtin === "chibi") ?? bot;
  if (state.welcomeOpen || mode === "wizard") {
    return (
      <SetupWizard
        chibi={chibi}
        managed={managed}
        desktop={localDesktopPage()}
        initialStep={state.welcomeStep}
        onClose={(reason) => {
          setDismissed(true);
          dispatch({ type: "toggleWelcome", open: false });
          // finishing hands over to the guided tour on the real interface
          if (reason === "finished") dispatch({ type: "toggleTour", open: true });
        }}
      />
    );
  }
  if (mode === "card") {
    return (
      <FinishSetupCard
        onContinue={() => dispatch({ type: "toggleWelcome", open: true })}
        onDismiss={() => {
          setDismissed(true);
          const setup = { ...readProgress(state.config?.onboarding), cardDismissedAt: new Date().toISOString() };
          void api("/api/config", { method: "PUT", body: JSON.stringify({ onboarding: { setup } }), timeoutMs: 10_000 })
            .then((config) => dispatch({ type: "configStatus", config }))
            .catch(() => {});
        }}
      />
    );
  }
  return null;
}
