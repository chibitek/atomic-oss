// Atomic Live toggle in the chat header (docs/atomic-live.md): drive This computer
// live with this bot. Desktop app only; the HUD pill and pointing overlay
// open on the screen while it is on.
import { useEffect, useState, useSyncExternalStore } from "react";
import { Loader2, MousePointerClick } from "lucide-react";
import { cn } from "@/lib/cn";
import { api } from "@/lib/api-client";
import { t } from "@/lib/i18n";
import { activeAtomicLive, atomicLiveApi, atomicLiveVersion, startAtomicLive, stopAtomicLive, subscribeAtomicLive, type AtomicLiveText } from "@/lib/atomic-live";
import type { AtomicLiveSpeechBridge } from "@/lib/atomic-live-voice";
import { geminiLiveVoiceActive, useGeminiLiveVoicePrefs } from "@/lib/gemini-live-settings";
import { createGeminiLiveApiClient, createGeminiLiveVoice } from "@/lib/gemini-live-voice";
import { useStore, type Bot } from "@/state/store";
import { Tooltip } from "./Tooltip";

function atomicLiveText(): AtomicLiveText {
  return {
    hud: {
      pause: t("atomicLive.pause"),
      resume: t("atomicLive.resume"),
      stop: t("atomicLive.stop"),
      placeholder: t("atomicLive.placeholder"),
      send: t("atomicLive.send"),
      mute: t("atomicLive.mute"),
      unmute: t("atomicLive.unmute"),
      retry: t("atomicLive.retryMic"),
      listening: t("atomicLive.listening"),
      muted: t("atomicLive.micMuted"),
      micPaused: t("atomicLive.micPaused"),
      micDenied: t("atomicLive.micDenied"),
      micUnavailable: t("atomicLive.micUnavailable"),
      incognitoShield: t("atomicLive.incognitoShield"),
      duplex: t("atomicLive.duplex"),
      localVoice: t("atomicLive.localVoice"),
      bargeIn: t("atomicLive.bargeIn"),
      speaking: t("atomicLive.speaking"),
      statusListening: t("atomicLive.statusListening"),
      statusHearing: t("atomicLive.statusHearing"),
      statusThinking: t("atomicLive.statusThinking"),
      statusPaused: t("atomicLive.statusPaused"),
      statusMuted: t("atomicLive.statusMuted"),
      statusMicOff: t("atomicLive.statusMicOff"),
    },
    ready: t("atomicLive.ready"),
    paused: t("atomicLive.paused"),
    tookOver: t("atomicLive.tookOver"),
    working: (bot) => t("atomicLive.working", { bot }),
    failed: t("atomicLive.failed"),
  };
}

/** Atomic's on-device speech helper (electron/speech.mjs), when this build has it. */
function speechBridge(): AtomicLiveSpeechBridge | null {
  const ogb = window.ogb;
  if (!ogb?.speechStart || !ogb.speechStop || !ogb.onSpeechTranscript || !ogb.onSpeechEnd) return null;
  return {
    speechStart: (options) => ogb.speechStart(options),
    speechStop: () => ogb.speechStop(),
    onSpeechTranscript: (cb) => ogb.onSpeechTranscript(cb),
    onSpeechEnd: (cb) => ogb.onSpeechEnd(cb),
  };
}

export function AtomicLiveButton({ bot }: { bot: Bot }) {
  const { dispatch } = useStore();
  useSyncExternalStore(subscribeAtomicLive, atomicLiveVersion, atomicLiveVersion);
  const [geminiPrefs] = useGeminiLiveVoicePrefs();
  const [starting, setStarting] = useState(false);
  const [cloudConnected, setCloudConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bridge = window.ogb?.atomicLive;
  const driver = activeAtomicLive();
  const on = driver?.botId === bot.id && driver.view().state !== "off";
  // Planned steps run on the bot's own computer, so it must be This computer.
  const local = bot.computer === "local";

  useEffect(() => {
    if (driver?.botId === bot.id) driver.botBusy(Boolean(bot.busy));
  }, [driver, bot.id, bot.busy]);

  useEffect(() => {
    if (!on) setCloudConnected(false);
  }, [on]);

  if (!bridge || window.ogb?.remoteClient?.active === true) return null;
  const useGeminiCloud = geminiLiveVoiceActive(geminiPrefs);

  async function toggle() {
    setError(null);
    if (on) return void stopAtomicLive();
    setStarting(true);
    try {
      await startAtomicLive({
        api: atomicLiveApi(api),
        bridge: bridge!,
        botId: bot.id,
        botName: bot.name,
        text: atomicLiveText(),
        speech: useGeminiCloud ? null : speechBridge(),
        cloudVoice: useGeminiCloud
          ? ({ onChange }) =>
              createGeminiLiveVoice({
                api: createGeminiLiveApiClient(api),
                botId: bot.id,
                model: geminiPrefs.model,
                threadId: bot.threadId,
                onChange,
                onConnectionChange: setCloudConnected,
                onControl: (action) => {
                  const active = activeAtomicLive();
                  if (!active || active.botId !== bot.id) return;
                  if (action === "stop") void active.handle({ type: "stop" });
                  else if (action === "pause" || action === "wait") void active.handle({ type: "pause", reason: "hud" });
                  else if (action === "resume") void active.handle({ type: "resume" });
                },
              })
          : undefined,
        send: (message) => dispatch({ type: "send", botId: bot.id, text: message, threadId: bot.threadId }),
        interrupt: () => dispatch({ type: "interrupt", botId: bot.id, threadId: bot.threadId }),
      });
    } catch (failure) {
      setError(failure instanceof Error && failure.message ? failure.message : t("atomicLive.failed"));
    } finally {
      setStarting(false);
    }
  }

  const label = error ?? (on ? (cloudConnected ? t("atomicLive.cloudConnected") : t("atomicLive.turnOff")) : local ? t("atomicLive.turnOn") : t("atomicLive.needsThisComputer"));
  return (
    <Tooltip label={label} align="end"><button
      type="button"
      data-testid="atomic-live-toggle"
      onClick={() => void toggle()}
      aria-label={label}
      aria-pressed={on}
      disabled={starting || (!on && !local)}
      className={cn("relative rounded-md p-1.5 hover:bg-raised disabled:opacity-50", on ? "text-accent" : error ? "text-danger" : "text-ink-secondary hover:text-ink")}
    >
      {starting ? <Loader2 size={18} className="animate-spin" /> : <MousePointerClick size={18} />}
      {on && cloudConnected && (
        <span
          data-testid="atomic-live-cloud-indicator"
          aria-hidden="true"
          className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-surface"
        />
      )}
    </button></Tooltip>
  );
}
