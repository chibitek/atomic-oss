// The one-time intro to Primary Bot, after the update that brought it:
// Chibi is the Primary Bot, there is nothing to choose. Shown once per
// install (this computer's storage, and a server flag so another window or
// a reinstalled renderer does not show it again), only to someone who can
// change the setting it points to, and never over the welcome flow or tour.
import { useEffect, useRef, useState } from "react";
import { Star } from "lucide-react";

import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { introDue, markIntroSeenLocally, readIntroSeen } from "@/lib/primary-bot";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { welcomeDue } from "@/lib/onboarding";
import { emailGateDone } from "@/lib/welcome-gate";
import { CHIEF_OF_STAFF_AVATAR_URL, CHIEF_OF_STAFF_NAME } from "../../shared/chief-of-staff";
import type { PrimaryBotView } from "../../shared/primary-bot";

export function PrimaryBotIntroCard({ onGotIt, onSettings }: { onGotIt: () => void; onSettings: () => void }) {
  const gotIt = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    gotIt.current?.focus();
    return () => previous?.focus();
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" data-primary-bot-intro>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="primary-bot-intro-title"
        aria-describedby="primary-bot-intro-body"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onGotIt();
          }
        }}
        className="animate-panel-in w-full max-w-[380px] rounded-3xl border border-white/15 bg-panel/70 p-6 text-center shadow-2xl shadow-black/40 backdrop-blur-2xl backdrop-saturate-150"
      >
        <div className="relative mx-auto size-[72px]">
          <img src={CHIEF_OF_STAFF_AVATAR_URL} alt={CHIEF_OF_STAFF_NAME} className="size-[72px] rounded-full object-cover ring-1 ring-white/20" />
          <span className="absolute -bottom-0.5 -right-0.5 flex size-6 items-center justify-center rounded-full bg-accent text-white shadow-md ring-2 ring-panel" aria-hidden>
            <Star size={13} fill="currentColor" />
          </span>
        </div>
        <h2 id="primary-bot-intro-title" className="mt-4 text-[17px] font-semibold text-ink">{t("primaryBot.intro.title")}</h2>
        <p id="primary-bot-intro-body" className="mt-2 text-[13.5px] leading-relaxed text-ink-secondary">{t("primaryBot.intro.body")}</p>
        <div className="mt-5 flex gap-2">
          <button type="button" onClick={onSettings} className="flex-1 rounded-xl bg-control px-3 py-2 text-[13px] text-ink hover:bg-raised-hover">
            {t("primaryBot.intro.settings")}
          </button>
          <button ref={gotIt} type="button" onClick={onGotIt} className="flex-1 rounded-xl bg-accent px-3 py-2 text-[13px] font-medium text-white">
            {t("primaryBot.intro.gotIt")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** App-level: shows the intro once, when it is due. */
export function PrimaryBotIntro() {
  const { state, dispatch } = useStore();
  const canManage = useOwnerOrAdmin() === true;
  const [seenLocally, setSeenLocally] = useState(readIntroSeen);
  const [serverSeenAt, setServerSeenAt] = useState<number | undefined | null>(null);
  useEffect(() => {
    if (!canManage || seenLocally || !window.ogb) return;
    let alive = true;
    void api<PrimaryBotView>("/api/primary-bot")
      .then((view) => {
        if (alive) setServerSeenAt(view.introSeenAt);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [canManage, seenLocally]);

  const remoteClient = window.ogb?.remoteClient?.active === true;
  // The desktop app, like "What's new": it marks the update that brought
  // Primary Bot. The phone shows its own (ios/App/PrimaryBotIntroView.swift).
  const desktop = Boolean(window.ogb) && !remoteClient;
  const welcomeDone = Boolean(state.config) && !state.welcomeOpen && !state.tourOpen &&
    !welcomeDue(state.config, { remoteClient, legacyDone: emailGateDone() });
  if (!desktop || serverSeenAt === null || !introDue({ seenLocally, serverSeenAt, canManage, welcomeDone })) return null;

  const close = () => {
    markIntroSeenLocally();
    setSeenLocally(true);
    void api("/api/primary-bot/intro", { method: "POST" }).catch(() => undefined);
  };
  return (
    <PrimaryBotIntroCard
      onGotIt={close}
      onSettings={() => {
        close();
        dispatch({ type: "toggleAppSettings", open: true, section: "general" });
      }}
    />
  );
}
