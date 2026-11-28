// Settings > General > Voice: the spoken-reply voice, back where people look
// for it. Voices belong to each bot (Bot settings > Voice & alerts has the
// same picker); this tab opens on Chibi, the Primary Bot, and can switch to
// any other bot.
import { useState } from "react";

import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { isPrimaryBot } from "../../shared/primary-bot";
import { VoiceSettings } from "./VoiceSettings";

export function AppVoiceSettings() {
  const { state, dispatch } = useStore();
  const bots = state.bots;
  const [chosenId, setChosenId] = useState<string | null>(null);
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
      <VoiceSettings key={bot.id} bot={bot} onPatch={(patch) => dispatch({ type: "updateBot", botId: bot.id, patch })} />
    </div>
  );
}
