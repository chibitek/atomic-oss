// Settings > General > Voice: the spoken-reply voice, back where people look
// for it. Voices belong to each bot (Bot settings > Voice & alerts has the
// same picker); this tab opens on Chibi, the Primary Bot, and can switch to
// any other bot.
import { useState } from "react";

import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { useVoiceStyle, VOICE_STYLES, parseVoiceStyle } from "@/lib/voice-style";
import {
  GEMINI_LIVE_MODELS,
  parseGeminiLiveModel,
  useGeminiLiveVoicePrefs,
} from "@/lib/gemini-live-settings";
import { isPrimaryBot } from "../../shared/primary-bot";
import { VoiceSettings } from "./VoiceSettings";

export function AppVoiceSettings() {
  const { state, dispatch } = useStore();
  const bots = state.bots;
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [style, setStyle] = useVoiceStyle();
  const [geminiLive, setGeminiLive] = useGeminiLiveVoicePrefs();
  const bot =
    bots.find((entry) => entry.id === chosenId) ??
    bots.find(isPrimaryBot) ??
    bots.find((entry) => entry.id === state.selectedId) ??
    bots[0];

  if (!bot) return <div className="rounded-xl bg-card p-4 text-[13px] text-ink-secondary">{t("settings.voice.noBots")}</div>;

  return (
    <div className="flex flex-col gap-4">
      <label className="flex items-center justify-between gap-4 rounded-xl bg-card p-4">
        <div>
          <div className="text-[15px] font-medium text-ink">{t("settings.voice.botLabel")}</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">{t("settings.voice.botHint")}</div>
        </div>
        <select
          data-voice-bot
          className="rounded-lg border border-line bg-surface px-2 py-1.5 text-[13px] text-ink"
          value={bot.id}
          onChange={(event) => setChosenId(event.target.value)}
        >
          {bots.map((entry) => (
            <option key={entry.id} value={entry.id}>{entry.name}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center justify-between gap-4 rounded-xl bg-card p-4">
        <div>
          <div className="text-[15px] font-medium text-ink">{t("settings.voice.styleLabel")}</div>
          <div className="mt-0.5 text-[13px] text-ink-secondary">{t("settings.voice.styleHint")}</div>
        </div>
        <select
          data-voice-style
          className="rounded-lg border border-line bg-surface px-2 py-1.5 text-[13px] text-ink"
          value={style}
          onChange={(event) => setStyle(parseVoiceStyle(event.target.value))}
        >
          {VOICE_STYLES.map((entry) => (
            <option key={entry} value={entry}>{t(`settings.voice.style.${entry}`)}</option>
          ))}
        </select>
      </label>
      <div className="flex flex-col gap-3 rounded-xl bg-card p-4" data-gemini-live-section>
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[15px] font-medium text-ink">{t("settings.voice.geminiLive.title")}</span>
              <span className="rounded-full border border-line bg-surface px-2 py-0.5 text-[11px] font-medium text-ink-secondary">
                {t("settings.voice.geminiLive.badge")}
              </span>
            </div>
            <div className="mt-1 text-[13px] text-ink-secondary">{t("settings.voice.geminiLive.hint")}</div>
          </div>
          <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 text-[13px] text-ink">
            <input
              type="checkbox"
              data-gemini-live-toggle
              checked={geminiLive.enabled}
              onChange={(event) => setGeminiLive({ enabled: event.target.checked })}
              className="h-4 w-4 accent-accent"
            />
            <span>{geminiLive.enabled ? t("settings.voice.geminiLive.on") : t("settings.voice.geminiLive.off")}</span>
          </label>
        </div>
        <div className="rounded-lg border border-line/70 bg-surface px-3 py-2 text-[12px] text-ink-secondary" data-gemini-live-privacy>
          {t("settings.voice.geminiLive.privacy")}
        </div>
        <label className="flex items-center justify-between gap-4">
          <div>
            <div className="text-[13px] font-medium text-ink">{t("settings.voice.geminiLive.modelLabel")}</div>
            <div className="text-[12px] text-ink-secondary">{t("settings.voice.geminiLive.modelHint")}</div>
          </div>
          <select
            data-gemini-live-model
            disabled={!geminiLive.enabled}
            className="rounded-lg border border-line bg-surface px-2 py-1.5 text-[13px] text-ink disabled:opacity-50"
            value={geminiLive.model}
            onChange={(event) => setGeminiLive({ model: parseGeminiLiveModel(event.target.value) })}
          >
            {GEMINI_LIVE_MODELS.map((model) => (
              <option key={model} value={model}>
                {t(`settings.voice.geminiLive.model.${model}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <VoiceSettings key={bot.id} bot={bot} onPatch={(patch) => dispatch({ type: "updateBot", botId: bot.id, patch })} />
    </div>
  );
}
