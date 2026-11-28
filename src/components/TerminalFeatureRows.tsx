import { Switch } from "./SettingsPrimitives";
import { localTerminalEnabled, terminalEnabled } from "@/lib/feature-flags";
import { t } from "@/lib/i18n";
import { useStore } from "@/state/store";

export type TerminalFeature = "terminal" | "localTerminal";

function Row({ title, text, aria, checked, disabled, onClick }: { title: string; text: string; aria: string; checked: boolean; disabled: boolean; onClick: () => void }) {
  return (
    <div className="mt-4 flex items-center justify-between gap-4 border-t border-hairline/30 pt-4">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-ink">{title}</div>
        <div className="mt-0.5 text-[12px] leading-relaxed text-ink-secondary">{text}</div>
      </div>
      <Switch checked={checked} aria-label={aria} disabled={disabled} onClick={onClick} className="disabled:cursor-wait disabled:opacity-50" />
    </div>
  );
}

/** Settings > Experimental: the Terminal tab and its shell on this computer (docs/computer-terminal.md). */
export function TerminalFeatureRows({ saving, toggle }: { saving: boolean; toggle: (feature: TerminalFeature, next: boolean) => void | Promise<void> }) {
  const { state } = useStore();
  const terminal = terminalEnabled(state.config);
  const localTerminal = localTerminalEnabled(state.config);
  return (
    <>
      <Row
        title={t("settings.experimental.terminal")}
        text={terminal ? t("settings.experimental.terminalOn") : t("settings.experimental.terminalOff")}
        aria={t("settings.experimental.terminalAria")}
        checked={terminal}
        disabled={saving}
        onClick={() => void toggle("terminal", !terminal)}
      />
      <Row
        title={t("settings.experimental.localTerminal")}
        text={localTerminal ? t("settings.experimental.localTerminalOn") : t("settings.experimental.localTerminalOff")}
        aria={t("settings.experimental.localTerminalAria")}
        checked={localTerminal}
        disabled={saving || !terminal}
        onClick={() => void toggle("localTerminal", !localTerminal)}
      />
    </>
  );
}
