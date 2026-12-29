// Step 9: microphone, Screen Recording and Accessibility. Each gets a "why"
// first, then the button that makes macOS ask. Asking first matters: macOS
// lists an app under Privacy & Security only after the app has asked, so
// sending a person to System Settings before that showed a list without
// Atomic in it (0.1.123). If the person said no before, macOS will not ask
// again, so the screen shows a picture of where to click and a button that
// opens the right page.
//
// Microphone and Accessibility are read live and turn green on their own.
// Screen Recording is cached per process by macOS 15 and later: a switch
// turned on in System Settings takes effect after Atomic restarts, which
// macOS itself offers ("Quit & Reopen"), so the screen says that instead of
// claiming it is still off.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Check, Mic, MonitorUp, MousePointerClick, RotateCcw, Settings } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { primaryButton, secondaryButton, WhatIsThis } from "../parts";

export type MicStatus = "granted" | "denied" | "not-determined" | "unknown";

export type PermissionPane = "mic" | "screen" | "accessibility";

/** Screen Recording and Accessibility: "granted" is certain; anything else
 * is "not yet" (for Screen Recording, possibly on and waiting for a restart). */
export type GrantStatus = "granted" | "notGranted" | "unknown";

export function grantStatus(raw: string | undefined): GrantStatus {
  if (raw === "granted") return "granted";
  if (raw === undefined || raw === "unknown" || raw === "unsupported") return "unknown";
  return "notGranted";
}

export function micStatus(raw: string | undefined): MicStatus {
  if (raw === "granted") return "granted";
  if (raw === "denied" || raw === "restricted") return "denied";
  if (raw === "not-determined") return "not-determined";
  return "unknown";
}

/** A drawing of System Settings → Privacy & Security, with Atomic's switch
 * circled, so a person knows exactly where to click. */
const PANE_COPY = {
  mic: { title: "setup.permissions.mic", picture: "setup.permissions.pictureMic", caption: "setup.permissions.captionMic" },
  screen: { title: "setup.permissions.screen", picture: "setup.permissions.pictureScreen", caption: "setup.permissions.captionScreen" },
  accessibility: { title: "setup.permissions.accessibility", picture: "setup.permissions.pictureAccessibility", caption: "setup.permissions.captionAccessibility" },
} as const;

export function SystemSettingsPicture({ pane }: { pane: PermissionPane }) {
  const copy = PANE_COPY[pane];
  const title = t(copy.picture);
  return (
    <figure className="mt-3">
      <svg viewBox="0 0 320 150" role="img" aria-label={title} className="w-full rounded-lg border border-hairline/40 bg-app">
        <rect x="0" y="0" width="320" height="150" rx="8" className="fill-panel" />
        <rect x="0" y="0" width="92" height="150" rx="8" className="fill-inset" />
        <circle cx="12" cy="12" r="3.5" fill="#ff5f57" />
        <circle cx="23" cy="12" r="3.5" fill="#febc2e" />
        <circle cx="34" cy="12" r="3.5" fill="#28c840" />
        <text x="10" y="40" fontSize="8" className="fill-ink-secondary">{t("setup.permissions.pictureGeneral")}</text>
        <rect x="6" y="52" width="80" height="16" rx="4" className="fill-accent" opacity="0.18" />
        <text x="10" y="63" fontSize="8" fontWeight="600" className="fill-ink">{t("setup.permissions.picturePrivacy")}</text>
        <text x="10" y="84" fontSize="8" className="fill-ink-secondary">{t("setup.permissions.pictureNotifications")}</text>
        <text x="104" y="24" fontSize="10" fontWeight="700" className="fill-ink">{t(copy.title)}</text>
        {[0, 1, 2].map((row) => (
          <g key={row} transform={`translate(104 ${40 + row * 30})`}>
            <rect width="204" height="24" rx="5" className={row === 1 ? "fill-accent" : "fill-inset"} opacity={row === 1 ? 0.12 : 1} />
            <rect x="8" y="6" width="12" height="12" rx="3" className={row === 1 ? "fill-accent" : "fill-hairline"} />
            <text x="26" y="16" fontSize="8.5" fontWeight={row === 1 ? 700 : 400} className="fill-ink">
              {row === 1 ? "Atomic" : row === 0 ? "Notes" : "Zoom"}
            </text>
            <rect x="172" y="6" width="22" height="12" rx="6" fill={row === 1 ? "#34c759" : "#8e8e93"} opacity={row === 1 ? 1 : 0.4} />
            <circle cx={row === 1 ? 188 : 178} cy="12" r="5" fill="#fff" />
          </g>
        ))}
        <circle cx="287" cy="82" r="15" fill="none" stroke="#ff3b30" strokeWidth="2" />
      </svg>
      <figcaption className="mt-1.5 text-[11.5px] leading-relaxed text-ink-secondary">
        {t(copy.caption)}
      </figcaption>
    </figure>
  );
}

function PermissionCard({
  pane,
  icon,
  title,
  why,
  granted,
  children,
}: {
  pane: PermissionPane;
  icon: ReactNode;
  title: string;
  why: string;
  granted: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-hairline/40 bg-card p-3.5" data-permission={pane} data-status={granted ? "granted" : "not-granted"}>
      <div className="flex items-start gap-3">
        {icon}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            {title}
            {granted && (
              <span className="inline-flex items-center gap-1 text-[12px] font-medium text-success">
                <Check size={14} aria-hidden="true" />
                {t("setup.permissions.on")}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{why}</p>
        </div>
      </div>
      {!granted && children}
    </div>
  );
}

function OpenSettingsButton({ pane, onOpenSettings }: { pane: PermissionPane; onOpenSettings: (pane: PermissionPane) => void }) {
  return (
    <button type="button" onClick={() => onOpenSettings(pane)} className={cn(primaryButton, "mt-2.5")}>
      <Settings size={14} aria-hidden="true" />
      {t("setup.permissions.openSettings")}
    </button>
  );
}

export function PermissionsView({
  mic,
  screen = "unknown",
  accessibility = "unknown",
  why,
  onWhy,
  onAllowMic,
  onAskScreen = () => {},
  onAskAccessibility = () => {},
  onOpenSettings,
  onRestart,
  screenAsked = false,
  screenOpened,
  accessibilityAsked = false,
}: {
  mic: MicStatus;
  screen?: GrantStatus;
  accessibility?: GrantStatus;
  /** Which "why" screen is open before macOS asks. */
  why: PermissionPane | null;
  onWhy: (which: PermissionPane | null) => void;
  onAllowMic: () => void;
  /** Make macOS ask for Screen Recording (and list Atomic in Settings). */
  onAskScreen?: () => void;
  /** Make macOS ask for Accessibility (and list Atomic in Settings). */
  onAskAccessibility?: () => void;
  onOpenSettings: (pane: PermissionPane) => void;
  /** Quit and reopen Atomic so a new Screen Recording grant applies. */
  onRestart?: () => void;
  /** macOS was asked for Screen Recording on this screen. */
  screenAsked?: boolean;
  screenOpened: boolean;
  /** macOS was asked for Accessibility on this screen. */
  accessibilityAsked?: boolean;
}) {
  const iconClass = "mt-0.5 shrink-0 text-ink-secondary";
  return (
    <div className="mt-4 flex flex-col gap-3">
      <PermissionCard pane="mic" icon={<Mic size={18} className={iconClass} aria-hidden="true" />} title={t("setup.permissions.mic")} why={t("setup.permissions.micWhy")} granted={mic === "granted"}>
        {why !== "mic" && mic !== "denied" && (
          <button type="button" onClick={() => onWhy("mic")} className={cn(secondaryButton, "mt-3")}>
            {t("setup.permissions.turnOn")}
          </button>
        )}
        {why === "mic" && mic === "not-determined" && (
          <div className="mt-3 rounded-lg bg-inset p-3">
            <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.micBeforeAsk")}</p>
            <button type="button" onClick={onAllowMic} className={cn(primaryButton, "mt-2.5")}>
              {t("setup.permissions.askMac")}
            </button>
          </div>
        )}
        {(mic === "denied" || (why === "mic" && mic === "unknown")) && (
          <>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.micDenied")}</p>
            <SystemSettingsPicture pane="mic" />
            <OpenSettingsButton pane="mic" onOpenSettings={onOpenSettings} />
          </>
        )}
      </PermissionCard>

      <PermissionCard pane="screen" icon={<MonitorUp size={18} className={iconClass} aria-hidden="true" />} title={t("setup.permissions.screen")} why={t("setup.permissions.screenWhy")} granted={screen === "granted"}>
        {why !== "screen" && !screenAsked && (
          <button type="button" onClick={() => onWhy("screen")} className={cn(secondaryButton, "mt-3")}>
            {t("setup.permissions.turnOn")}
          </button>
        )}
        {why === "screen" && !screenAsked && (
          <div className="mt-3 rounded-lg bg-inset p-3">
            <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.screenBeforeAsk")}</p>
            <button type="button" onClick={onAskScreen} className={cn(primaryButton, "mt-2.5")}>
              {t("setup.permissions.askMac")}
            </button>
          </div>
        )}
        {screenAsked && (
          <>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.screenHow")}</p>
            <SystemSettingsPicture pane="screen" />
            <OpenSettingsButton pane="screen" onOpenSettings={onOpenSettings} />
            {screenOpened && (
              <div role="status" className="mt-3 rounded-lg bg-inset p-3">
                <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.screenAfter")}</p>
                {onRestart && (
                  <button type="button" onClick={onRestart} className={cn(secondaryButton, "mt-2.5")}>
                    <RotateCcw size={14} aria-hidden="true" />
                    {t("setup.permissions.restart")}
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </PermissionCard>

      <PermissionCard
        pane="accessibility"
        icon={<MousePointerClick size={18} className={iconClass} aria-hidden="true" />}
        title={t("setup.permissions.accessibility")}
        why={t("setup.permissions.accessibilityWhy")}
        granted={accessibility === "granted"}
      >
        {why !== "accessibility" && !accessibilityAsked && (
          <button type="button" onClick={() => onWhy("accessibility")} className={cn(secondaryButton, "mt-3")}>
            {t("setup.permissions.turnOn")}
          </button>
        )}
        {why === "accessibility" && !accessibilityAsked && (
          <div className="mt-3 rounded-lg bg-inset p-3">
            <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.accessibilityBeforeAsk")}</p>
            <button type="button" onClick={onAskAccessibility} className={cn(primaryButton, "mt-2.5")}>
              {t("setup.permissions.askMac")}
            </button>
          </div>
        )}
        {accessibilityAsked && (
          <>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.accessibilityHow")}</p>
            <SystemSettingsPicture pane="accessibility" />
            <OpenSettingsButton pane="accessibility" onOpenSettings={onOpenSettings} />
          </>
        )}
      </PermissionCard>
    </div>
  );
}

export function PermissionsStep({ onGranted }: { onGranted: () => void }) {
  const [mic, setMic] = useState<MicStatus>("unknown");
  const [screen, setScreen] = useState<GrantStatus>("unknown");
  const [accessibility, setAccessibility] = useState<GrantStatus>("unknown");
  const [why, setWhy] = useState<PermissionPane | null>(null);
  const [screenAsked, setScreenAsked] = useState(false);
  const [screenOpened, setScreenOpened] = useState(false);
  const [accessibilityAsked, setAccessibilityAsked] = useState(false);
  const read = useCallback(() =>
    window.ogb?.permStatus?.().then((status) => {
      setMic(micStatus(status.mic));
      setScreen(grantStatus(status.screen));
      setAccessibility(grantStatus(status.accessibility));
    }).catch(() => {}), []);
  useEffect(() => {
    void read();
    // the person may switch one on in System Settings and come back
    const timer = window.setInterval(() => void read(), 2_000);
    return () => window.clearInterval(timer);
  }, [read]);
  const anyGranted = mic === "granted" || screen === "granted" || accessibility === "granted";
  useEffect(() => {
    if (anyGranted) onGranted();
  }, [anyGranted, onGranted]);
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.permissions.intro")}</p>
      <PermissionsView
        mic={mic}
        screen={screen}
        accessibility={accessibility}
        why={why}
        onWhy={setWhy}
        onAllowMic={() => void window.ogb?.permRequestMic?.().then(() => read())}
        onAskScreen={() => {
          setScreenAsked(true);
          // Older shells cannot ask: System Settings is the only way there.
          if (!window.ogb?.permRequestScreen) return;
          void window.ogb.permRequestScreen().then(() => read(), () => {});
        }}
        onAskAccessibility={() => {
          setAccessibilityAsked(true);
          void window.ogb?.permRequestAccessibility?.().then(() => read(), () => {});
        }}
        onOpenSettings={(pane) => {
          void window.ogb?.permOpenSettings?.(pane);
          if (pane === "screen") setScreenOpened(true);
        }}
        onRestart={window.ogb?.relaunch ? () => void window.ogb?.relaunch?.() : undefined}
        screenAsked={screenAsked}
        screenOpened={screenOpened}
        accessibilityAsked={accessibilityAsked}
      />
      <WhatIsThis>
        <p>{t("setup.permissions.what")}</p>
      </WhatIsThis>
    </div>
  );
}
