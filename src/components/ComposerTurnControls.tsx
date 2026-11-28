import { Pause, Play, Square } from "lucide-react";
import { t } from "@/lib/i18n";

/** Stop ends the turn. Pause holds pending permission asks (and the next one)
 * so the turn waits instead of auto-denying and continuing unattended. */
export function ComposerTurnControls({
  busy,
  locked,
  held,
  canHold,
  onStop,
  onPause,
  onResume,
}: {
  busy: boolean;
  locked: boolean;
  held: boolean;
  canHold: boolean;
  onStop: () => void;
  onPause: () => void;
  onResume: () => void;
}) {
  if (!busy || locked) return null;
  return (
    <>
      {canHold && (
        <button
          onClick={held ? onResume : onPause}
          aria-label={held ? t("chat.resumeTurn") : t("chat.pauseTurn")}
          title={held ? t("chat.resumeTurn") : t("approval.pause.hint")}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink"
        >
          {held ? <Play size={14} className="fill-current" /> : <Pause size={14} className="fill-current" />}
        </button>
      )}
      <button
        onClick={onStop}
        aria-label={t("chat.stopTurn")}
        className="flex size-8 shrink-0 items-center justify-center rounded-full text-ink-secondary hover:bg-raised hover:text-ink"
        title={t("chat.stop")}
      >
        <Square size={14} className="fill-current" />
      </button>
    </>
  );
}
