import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";

/** Company or Personal scope for one MCP server, as a two-way segmented
 * control. Both options always render and the active one is lit, so the
 * current state is visible without a click (unlike the old label + switch).
 * Mirrors the scope picker in EngineKeyPanel. */
export function McpConnectionScopePicker({ name, personal, disabled, onChange }: {
  name: string;
  personal: boolean;
  disabled?: boolean;
  onChange: (personal: boolean) => void;
}) {
  const options: ReadonlyArray<{ value: boolean; labelKey: "owner.company" | "owner.personal" }> = [
    { value: false, labelKey: "owner.company" },
    { value: true, labelKey: "owner.personal" },
  ];
  return (
    <div className="ml-auto flex shrink-0 items-center" title={t("owner.connectionHint")}>
      <div role="radiogroup" aria-label={t("owner.connectionScope", { name })} className="flex rounded-lg bg-inset p-0.5">
        {options.map((option) => (
          <button key={option.labelKey} type="button" role="radio" aria-checked={personal === option.value} disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn("rounded-md px-2.5 py-1 text-[12px]", personal === option.value ? "bg-raised text-ink shadow-sm" : "text-ink-secondary hover:text-ink")}>
            {t(option.labelKey)}
          </button>
        ))}
      </div>
    </div>
  );
}
