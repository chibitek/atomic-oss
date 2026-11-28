import { Switch } from "./SettingsPrimitives";

/** One per-device capability under a paired phone in Remote access: a
 * title, what it allows, and the switch that grants it. */
export function DeviceCapabilityRow({ title, detail, ariaLabel, checked, disabled, onToggle }: {
  title: string;
  detail: string;
  ariaLabel: string;
  checked: boolean;
  disabled: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="mt-3 flex items-center justify-between gap-3 border-t border-hairline/30 pt-3">
      <div>
        <div className="text-[12px] text-ink">{title}</div>
        <div className="mt-0.5 text-[11px] text-ink-secondary">{detail}</div>
      </div>
      <Switch checked={checked} aria-label={ariaLabel} disabled={disabled} onClick={onToggle} />
    </div>
  );
}
