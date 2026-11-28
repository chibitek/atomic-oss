// Model: which provider/model this bot runs on, and how hard it thinks.
// Moved from SettingsPanel.tsx (~835-881). ModelPicker keeps `contained`:
// this section sits inside the dialog's overflow-y-auto scroller, where the
// picker's floating popover (absolute, ~480px tall) would open below the
// fold and only become visible by scrolling; the in-flow menu pushes the
// Effort card down instead and is fully visible where it opens.
import { EffortRow, ModelPicker } from "../ModelPicker";
import { useStore, type Bot } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { BOT_TIERS, botEngineMode, type BotTier } from "../../../shared/engine-tiers";
import { tierLabel } from "../EngineTiersSection";
import { useBotEditor } from "./BotEditorContext";
import { AddonsSection } from "./AddonsSection";

/** Tier picker and the Automatic / class / Pinned choice, next to the model picker.
 * Choosing a model in the picker pins it; Automatic clears the pin, and the
 * picked model becomes the fallback when nothing on the ladder is ready. */
function TierRow({ bot }: { bot: Bot }) {
  const { dispatch } = useStore();
  const mode = botEngineMode(bot);
  const automatic = mode.kind !== "pinned";
  const chibi = bot.builtin === "chibi";
  const choice = (pinned: boolean) => (
    <button
      type="button"
      role="radio"
      aria-checked={pinned ? mode.kind === "pinned" : mode.kind === "tier"}
      onClick={() => dispatch({ type: "updateBot", botId: bot.id, patch: { enginePin: pinned } })}
      className={cn(
        "rounded-full border px-2.5 py-1 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70",
        (pinned ? mode.kind === "pinned" : mode.kind === "tier") ? "border-accent/60 bg-control text-ink" : "border-hairline/40 text-ink-secondary hover:bg-control/60 hover:text-ink",
      )}
    >
      {pinned ? t("botModel.mode.pinned") : t("botModel.mode.automatic")}
    </button>
  );
  const hint = mode.kind === "class" ? t("botModel.mode.classHint", { name: mode.modelClass })
    : automatic ? t("botModel.mode.automaticHint") : t("botModel.mode.pinnedHint");
  return (
    <div className="rounded-xl bg-card p-4">
      <label className="flex items-center justify-between gap-3">
        <span>
          <span className="block text-[15px] font-medium text-ink">{t("botModel.tier.label")}</span>
          <span className="mt-0.5 block text-[13px] text-ink-secondary">{chibi ? t("botModel.tier.chibi") : t("botModel.tier.hint")}</span>
        </span>
        <select
          className="rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none [color-scheme:dark]"
          value={bot.tier ?? "writing"}
          disabled={chibi}
          onChange={(event) => dispatch({ type: "updateBot", botId: bot.id, patch: { tier: event.target.value as BotTier } })}
        >
          {BOT_TIERS.map((tier) => <option key={tier} value={tier}>{tierLabel(tier)}</option>)}
        </select>
      </label>
      <div className="mt-3 flex flex-wrap gap-1" role="radiogroup" aria-label={t("botModel.mode.label")}>
        {choice(false)}
        {mode.kind === "class" && (
          <span role="radio" aria-checked="true" className="rounded-full border border-accent/60 bg-control px-2.5 py-1 text-[12px] text-ink">
            {t("botModel.mode.class", { name: mode.modelClass })}
          </span>
        )}
        {choice(true)}
      </div>
      <p className="mt-2 text-[13px] text-ink-secondary">{hint}</p>
    </div>
  );
}

export function ModelSection({ bot }: { bot: Bot }) {
  const { state } = useStore();
  const { draft } = useBotEditor();
  const modelVariants = state.instances.find((instance) => instance.instanceId === bot.modelSelection.instanceId)?.capabilities?.modelVariants;
  return (
    <div className="flex flex-col gap-4">
      {!draft && <TierRow bot={bot} />}
      <div className="rounded-xl bg-card p-4">
        <ModelPicker
          bot={bot}
          contained
          label={
            <div>
              <div className="text-[15px] font-medium text-ink">Default model</div>
              <div className="mt-0.5 text-[13px] text-ink-secondary">
                {draft ? "Starting model for the new bot and its threads." : "For groups and new threads. Also updates the selected idle thread; other existing threads keep their model."}
              </div>
            </div>
          }
        />
      </div>

      {!draft && <AddonsSection bot={bot} />}

      {/* Share the model picker's effort choices, but edit the profile default. */}
      <EffortRow
        bot={bot}
        className="rounded-xl bg-card p-4"
        label={
          <div>
            <div className="text-[15px] font-medium text-ink">{modelVariants ? "Reasoning" : "Effort"}</div>
            {/* Says what the app does, not what the engine ends up at:
                Codex applies a level to the whole thread and has no way to
                take one back, so "currently: engine default" was a promise
                we could not keep for a thread that had already been sent
                one. Sending nothing is true on every engine. */}
            <div className="mt-0.5 text-[13px] text-ink-secondary">
              {modelVariants ? (draft ? "Starting reasoning variant for the new bot." : "For groups, new threads, and the selected idle thread. Other existing threads keep their variant.") : `How hard this bot thinks in groups and new threads${bot.modelSelection.effort ? "" : " (Default: no level is sent)"}`}
            </div>
          </div>
        }
      />
    </div>
  );
}
