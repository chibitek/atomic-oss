// The two lists that open above the message box: slash commands and @ tags.
import type { RefObject } from "react";
import { BookOpen, Bot as BotIcon, Target, User, Users } from "lucide-react";

import { cn } from "@/lib/cn";
import type { ComposerSlashCommand } from "@/lib/composer-commands";
import { t } from "@/lib/i18n";
import { normalizeState } from "@/lib/mascot";
import type { Bot } from "@/state/store";
import { BotAvatar } from "./Avatar";

export interface MentionChoice {
  id: string;
  name: string;
  bot?: Bot;
  /** Someone in a Channel or Team Room, and what is listed beside the name. */
  member?: { is: "chibi" | "person" | "group"; label: string };
}

interface PickerProps<T> {
  highlight: number;
  onHighlight: (index: number) => void;
  onPick: (choice: T) => void;
}

export function ComposerCommandPicker({ commands, highlight, onHighlight, onPick }: PickerProps<ComposerSlashCommand> & { commands: readonly ComposerSlashCommand[] }) {
  return (
    <div
      role="listbox"
      aria-label={t("composer.commands.aria")}
      className="absolute bottom-full left-2 z-20 mb-2 w-80 overflow-hidden rounded-xl border border-hairline/40 bg-raised shadow-lg"
    >
      <div className="border-b border-hairline/20 px-3 py-2 text-[10px] font-semibold uppercase tracking-[0.08em] text-ink-secondary">
        {t("composer.commands.title")}
      </div>
      {commands.map((command, index) => (
        <button
          key={command.id}
          type="button"
          role="option"
          aria-selected={index === highlight}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(command)}
          onMouseEnter={() => onHighlight(index)}
          className={cn(
            "flex w-full items-center gap-3 px-3 py-2.5 text-left",
            index === highlight ? "bg-raised-hover" : "",
          )}
        >
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent/10 text-accent">
            {command.id === "goal" ? (
              <Target size={15} aria-hidden="true" />
            ) : (
              <BookOpen size={15} aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-accent">{command.label}</span>
            <span className="block truncate text-xs text-ink-secondary">
              {command.description}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}

export function ComposerMentionPicker({ choices, highlight, onHighlight, onPick, listRef }: PickerProps<MentionChoice> & { choices: readonly MentionChoice[]; listRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div
      ref={listRef}
      role="listbox"
      aria-label={t("composer.mention.aria")}
      className="absolute bottom-full left-2 z-20 mb-2 max-h-72 w-72 overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl border border-hairline/40 bg-raised shadow-lg"
    >
      {choices.map((peer, i) => (
        <button
          key={peer.id}
          data-mention-index={i}
          role="option"
          aria-selected={i === highlight}
          onClick={() => onPick(peer)}
          onMouseEnter={() => onHighlight(i)}
          className={cn(
            "flex w-full items-center gap-2.5 px-3 py-2 text-left",
            i === highlight ? "bg-raised-hover" : "",
          )}
        >
          {peer.bot ? (
            <BotAvatar
              bot={peer.bot}
              state={normalizeState(peer.bot.mascotExpression) ?? "happy"}
              size={24}
            />
          ) : (
            <span className="flex size-6 items-center justify-center rounded-full bg-raised text-ink-secondary">
              {peer.member?.is === "chibi" ? <BotIcon size={14} aria-hidden="true" /> : peer.member?.is === "person" ? <User size={14} aria-hidden="true" /> : <Users size={14} aria-hidden="true" />}
            </span>
          )}
          <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-ink">{peer.name}</span>
          <span className="shrink-0 text-xs text-ink-secondary">
            {peer.member?.label ?? (peer.bot ? t("composer.mention.agent") : t("composer.mention.channel"))}
          </span>
        </button>
      ))}
    </div>
  );
}
