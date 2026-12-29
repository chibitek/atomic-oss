import { Pause, Play } from "lucide-react";

import { isBotHeld, isPausedHere, setPaused, type PauseKind } from "@/lib/bot-pause";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { useOwnerOrAdmin } from "@/lib/use-owner-or-admin";
import { useStore } from "@/state/store";

const LABELS = {
  bot: { pause: "pause.pauseBot", resume: "pause.resumeBot" },
  team: { pause: "pause.pauseTeam", resume: "pause.resumeTeam" },
} as const;

/** Pause or resume one bot, or every bot in a team. Only the owner or an Administrator sees it. */
export function PauseMenuItem({ kind, id, iconSize, className, onDone }: { kind: PauseKind; id: string; iconSize: number; className: string; onDone: () => void }) {
  const { state, dispatch } = useStore();
  if (useOwnerOrAdmin() !== true) return null;
  const paused = isPausedHere(state.config, kind, id);
  const byTeam = kind === "bot" && !paused && isBotHeld(state.config, id);
  const Icon = paused ? Play : Pause;
  return (
    <button
      type="button"
      role="menuitem"
      data-pause={paused ? "resume" : "pause"}
      disabled={byTeam}
      title={byTeam ? t("pause.byTeam") : undefined}
      className={cn(className, byTeam && "cursor-default opacity-40")}
      onClick={() => {
        void setPaused(kind, id, !paused).catch((error: unknown) => dispatch({ type: "error", message: error instanceof Error ? error.message : String(error) }));
        onDone();
      }}
    >
      <Icon size={iconSize} className="text-ink-secondary" />
      {t(LABELS[kind][paused ? "resume" : "pause"])}
    </button>
  );
}
