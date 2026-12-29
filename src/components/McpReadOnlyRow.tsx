import { t } from "@/lib/i18n";
import { Switch } from "./SettingsPrimitives";

/** Whether one server's read-only tools run without asking. */
export function McpReadOnlyRow({ name, on, disabled, onToggle }: { name: string; on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <div className="mt-3 flex items-start justify-between gap-4 border-t border-hairline/30 pt-3">
      <div className="min-w-0">
        <div className="text-[12.5px] font-medium text-ink">{t("mcp.readOnly.title")}</div>
        <p className="mt-0.5 text-[11.5px] leading-relaxed text-ink-secondary">{t("mcp.readOnly.desc")}</p>
      </div>
      <Switch
        checked={on}
        aria-label={t("mcp.readOnly.aria", { name })}
        disabled={disabled}
        onClick={onToggle}
        className="mt-0.5 shrink-0 disabled:cursor-wait disabled:opacity-50"
      />
    </div>
  );
}
