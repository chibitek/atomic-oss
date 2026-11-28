// Step 9: microphone and screen recording. Each gets a "why" first, then the
// button that makes macOS ask. If the person said no before, macOS will not
// ask again, so the screen shows a picture of where to click in System
// Settings and a button that opens the right page.
//
// Screen Recording has no reliable status on macOS 15 and later (it is cached
// per process), so it is never shown as granted here: the button opens the
// page, and macOS asks again the first time a bot needs to see the screen.
import { useEffect, useState } from "react";
import { Check, Mic, MonitorUp, Settings } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { primaryButton, secondaryButton, WhatIsThis } from "../parts";

export type MicStatus = "granted" | "denied" | "not-determined" | "unknown";

export function micStatus(raw: string | undefined): MicStatus {
  if (raw === "granted") return "granted";
  if (raw === "denied" || raw === "restricted") return "denied";
  if (raw === "not-determined") return "not-determined";
  return "unknown";
}

/** A drawing of System Settings → Privacy & Security, with Atomic's switch
 * circled, so a person knows exactly where to click. */
export function SystemSettingsPicture({ pane }: { pane: "mic" | "screen" }) {
  const title = pane === "mic" ? t("setup.permissions.pictureMic") : t("setup.permissions.pictureScreen");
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
        <text x="104" y="24" fontSize="10" fontWeight="700" className="fill-ink">{pane === "mic" ? t("setup.permissions.mic") : t("setup.permissions.screen")}</text>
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
        {pane === "mic" ? t("setup.permissions.captionMic") : t("setup.permissions.captionScreen")}
      </figcaption>
    </figure>
  );
}

export function PermissionsView({
  mic,
  why,
  onWhy,
  onAllowMic,
  onOpenSettings,
  screenOpened,
}: {
  mic: MicStatus;
  /** Which "why" screen is open before macOS asks. */
  why: "mic" | "screen" | null;
  onWhy: (which: "mic" | "screen" | null) => void;
  onAllowMic: () => void;
  onOpenSettings: (pane: "mic" | "screen") => void;
  screenOpened: boolean;
}) {
  return (
    <div className="mt-4 flex flex-col gap-3">
      <div className="rounded-xl border border-hairline/40 bg-card p-3.5" data-permission="mic" data-status={mic}>
        <div className="flex items-start gap-3">
          <Mic size={18} className="mt-0.5 shrink-0 text-ink-secondary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 text-[14px] font-semibold text-ink">
              {t("setup.permissions.mic")}
              {mic === "granted" && <Check size={15} className="text-success" aria-label={t("setup.permissions.on")} />}
            </div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.permissions.micWhy")}</p>
          </div>
        </div>
        {mic !== "granted" && why !== "mic" && mic !== "denied" && (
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
            <button type="button" onClick={() => onOpenSettings("mic")} className={cn(primaryButton, "mt-2.5")}>
              <Settings size={14} aria-hidden="true" />
              {t("setup.permissions.openSettings")}
            </button>
          </>
        )}
      </div>

      <div className="rounded-xl border border-hairline/40 bg-card p-3.5" data-permission="screen">
        <div className="flex items-start gap-3">
          <MonitorUp size={18} className="mt-0.5 shrink-0 text-ink-secondary" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold text-ink">{t("setup.permissions.screen")}</div>
            <p className="mt-0.5 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.permissions.screenWhy")}</p>
          </div>
        </div>
        {why !== "screen" ? (
          <button type="button" onClick={() => onWhy("screen")} className={cn(secondaryButton, "mt-3")}>
            {t("setup.permissions.turnOn")}
          </button>
        ) : (
          <>
            <p className="mt-3 text-[12.5px] leading-relaxed text-ink">{t("setup.permissions.screenHow")}</p>
            <SystemSettingsPicture pane="screen" />
            <button type="button" onClick={() => onOpenSettings("screen")} className={cn(primaryButton, "mt-2.5")}>
              <Settings size={14} aria-hidden="true" />
              {t("setup.permissions.openSettings")}
            </button>
            {screenOpened && <p role="status" className="mt-2 text-[12px] text-ink-secondary">{t("setup.permissions.screenAfter")}</p>}
          </>
        )}
      </div>
    </div>
  );
}

export function PermissionsStep({ onGranted }: { onGranted: () => void }) {
  const [mic, setMic] = useState<MicStatus>("unknown");
  const [why, setWhy] = useState<"mic" | "screen" | null>(null);
  const [screenOpened, setScreenOpened] = useState(false);
  useEffect(() => {
    const poll = () => window.ogb?.permStatus?.().then((status) => setMic(micStatus(status.mic))).catch(() => {});
    poll();
    // the person may switch it on in System Settings and come back
    const timer = window.setInterval(poll, 2_000);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    if (mic === "granted") onGranted();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mic]);
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.permissions.intro")}</p>
      <PermissionsView
        mic={mic}
        why={why}
        onWhy={setWhy}
        onAllowMic={() => void window.ogb?.permRequestMic?.().then(() => window.ogb?.permStatus?.().then((status) => setMic(micStatus(status.mic))))}
        onOpenSettings={(pane) => {
          void window.ogb?.permOpenSettings?.(pane);
          if (pane === "screen") setScreenOpened(true);
        }}
        screenOpened={screenOpened}
      />
      <WhatIsThis>
        <p>{t("setup.permissions.what")}</p>
      </WhatIsThis>
    </div>
  );
}
