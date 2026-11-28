// Identity: avatar, name, title, the short blurb every roster and the
// phone show, and the summary the chat's intro card shows. Long standing instructions belong in Soul (SoulSection) —
// this section only keeps the "View full" dialog for the blurb itself.
// Moved out of SettingsPanel.tsx (its header, avatar card, Name, Title,
// and Instructions block) with only the label and helper text changed.
import { useEffect, useState } from "react";
import { BookOpen, Lock, RefreshCw } from "lucide-react";

import { api, useStore, type Bot } from "@/state/store";
import type { MausMotion, MausState } from "@/lib/mascot";
import { cn } from "@/lib/cn";
import { BOT_PROFILE_LIMITS } from "../../../shared/bot-profile";
import { BOT_SUMMARY_MAX, botIntroSummary } from "../../../shared/bot-summary";
import { BotProfileAvatarCard } from "../BotProfileAvatarCard";
import { BotInstructionsDialog } from "../BotInstructionsDialog";
import { Field, inputCls } from "./field";
import type { BotPatch } from "./useBotSettingsDerived";
import { useBotEditor } from "./BotEditorContext";
import { randomBotName } from "@/lib/random-bot-name";
import { t } from "@/lib/i18n";

export function IdentitySection({
  bot,
  patch,
  activeState,
  mascotMotion,
  namePlaceholder,
}: {
  bot: Bot;
  patch: (patch: BotPatch) => void;
  activeState: MausState;
  mascotMotion: { kind: Exclude<MausMotion, "none">; nonce: number } | null;
  namePlaceholder?: string;
}) {
  const [instructionsOpen, setInstructionsOpen] = useState(false);
  const { draft } = useBotEditor();
  const { state } = useStore();

  return (
    <div className="flex flex-col gap-4">
      {bot.builtin && (
        <div id={`bot-builtin-${bot.id}`} className="flex items-center gap-2 rounded-lg bg-control px-3 py-2 text-[12px] text-ink-secondary">
          <Lock size={13} aria-hidden="true" className="shrink-0" />
          {t("botSettings.chibiLocked")}
        </div>
      )}
      <BotProfileAvatarCard bot={bot} activeState={activeState} mascotMotion={mascotMotion} onPatch={patch} />

      <div>
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <label htmlFor={`bot-name-${bot.id}`} className="text-[13px] text-ink-secondary">Name</label>
          {draft && <div className="flex flex-wrap gap-1">
            {(["female", "male"] as const).map(kind => <button
              key={kind}
              type="button"
              className="rounded-md px-2 py-1 text-xs text-ink-secondary hover:bg-control hover:text-ink"
              onClick={() => patch({ name: randomBotName(kind, bot.name, state.bots.map(existing => existing.name)) })}
            >{t(kind === "female" ? "newBot.randomFemaleName" : "newBot.randomMaleName")}</button>)}
          </div>}
        </div>
        <input
          id={`bot-name-${bot.id}`}
          className={cn(inputCls, bot.builtin && "cursor-not-allowed opacity-60")}
          maxLength={BOT_PROFILE_LIMITS.name}
          value={bot.name}
          placeholder={namePlaceholder}
          readOnly={Boolean(bot.builtin)}
          aria-describedby={bot.builtin ? `bot-builtin-${bot.id}` : undefined}
          onChange={(e) => { if (!bot.builtin) patch({ name: e.target.value }); }}
        />
      </div>
      <Field label="Title">
        <input
          className={inputCls}
          maxLength={BOT_PROFILE_LIMITS.title}
          placeholder="Describe what your agent does"
          value={bot.title}
          onChange={(e) => patch({ title: e.target.value })}
        />
      </Field>
      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3">
          <label htmlFor={`bot-instructions-${bot.id}`} className="text-[13px] text-ink-secondary">
            Blurb
          </label>
          <button
            type="button"
            onClick={() => setInstructionsOpen(true)}
            className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11.5px] font-medium text-accent-text hover:bg-accent/10"
          >
            <BookOpen size={12} /> View full
          </button>
        </div>
        <textarea
          id={`bot-instructions-${bot.id}`}
          className={cn(inputCls, "min-h-[72px] resize-y leading-relaxed")}
          maxLength={BOT_PROFILE_LIMITS.description}
          placeholder="One line on what this bot is for"
          aria-label="Blurb"
          value={bot.description}
          onChange={(e) => patch({ description: e.target.value })}
        />
        <div className="mt-1.5 flex items-start justify-between gap-3 text-[11px] text-ink-secondary">
          <span>Shown in rosters, on the phone, and to other bots. Standing instructions belong in Soul, which has room for a full document.</span>
          {/* The cap only matters when someone is near it; a counter under a
              one-line field otherwise reads as an invitation to fill it. */}
          {bot.description.length > 3_000 && (
            <span className="shrink-0 tabular-nums">
              {bot.description.length.toLocaleString()} / {BOT_PROFILE_LIMITS.description.toLocaleString()}
            </span>
          )}
        </div>
      </div>

      {!draft && <SummaryField bot={bot} patch={patch} />}

      {instructionsOpen && <BotInstructionsDialog bot={bot} inline={draft} onClose={() => setInstructionsOpen(false)} />}
    </div>
  );
}

/** The one or two sentences the chat's intro card shows. Saved on blur so
 * the server's plain-text cleanup never fights the caret. */
function SummaryField({ bot, patch }: { bot: Bot; patch: (patch: BotPatch) => void }) {
  const { dispatch } = useStore();
  const saved = bot.summary ?? "";
  const [text, setText] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => setText(saved), [saved]);

  const regenerate = async () => {
    setBusy(true);
    setError("");
    try {
      const response = await api<{ bot: Bot }>(`/api/bots/${bot.id}/summary`, { method: "POST", body: "{}" });
      dispatch({ type: "botPatched", bot: response.bot });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="block">
      <div className="mb-1.5 flex items-center justify-between gap-3">
        <label htmlFor={`bot-summary-${bot.id}`} className="text-[13px] text-ink-secondary">{t("botSettings.summary")}</label>
        <button
          type="button"
          disabled={busy}
          onClick={() => void regenerate()}
          className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11.5px] font-medium text-accent-text hover:bg-accent/10 disabled:opacity-60"
        >
          <RefreshCw size={12} aria-hidden="true" className={cn(busy && "animate-spin")} />
          {busy ? t("botSettings.summaryRegenerating") : t("botSettings.summaryRegenerate")}
        </button>
      </div>
      <textarea
        id={`bot-summary-${bot.id}`}
        className={cn(inputCls, "min-h-[56px] resize-y leading-relaxed")}
        maxLength={BOT_SUMMARY_MAX}
        placeholder={botIntroSummary({ description: bot.description, title: bot.title }) || t("botSettings.summaryPlaceholder")}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => { if (text.trim() !== saved) patch({ summary: text.trim() }); }}
      />
      <div className="mt-1.5 text-[11px] text-ink-secondary">{t("botSettings.summaryHelp")}</div>
      {error && <div role="alert" className="mt-1.5 text-[11.5px] text-danger">{error}</div>}
    </div>
  );
}
