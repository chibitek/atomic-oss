import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

export type BusySendMode = "queue" | "steer";

/** While a turn runs, choose what Enter does with the draft: Queue (the
 * default — additional information that runs after this turn) or Steer
 * (fold it into the running turn when the engine can). Neither stops the
 * running turn; only the Stop control does. */
export function ComposerBusySendMode({
  visible,
  mode,
  canSteer,
  onChange,
}: {
  visible: boolean;
  mode: BusySendMode;
  canSteer: boolean;
  onChange: (mode: BusySendMode) => void;
}) {
  if (!visible) return null;
  return (
    <div
      role="radiogroup"
      aria-label={t("composer.followUp.mode")}
      className="flex shrink-0 items-center rounded-full bg-raised p-0.5 text-[11px] font-medium"
      data-testid="busy-send-mode"
    >
      {(["queue", "steer"] as const).map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={mode === option}
          disabled={option === "steer" && !canSteer}
          onClick={() => onChange(option)}
          title={option === "queue" ? t("composer.send.queueHint") : t("composer.send.steer")}
          className={cn(
            "rounded-full px-2 py-0.5",
            mode === option ? "bg-accent text-white" : "text-ink-secondary hover:text-ink",
            option === "steer" && !canSteer && "opacity-40",
          )}
        >
          {option === "queue" ? t("composer.followUp.queue") : t("composer.followUp.steer")}
        </button>
      ))}
    </div>
  );
}
