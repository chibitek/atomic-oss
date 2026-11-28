import { Suspense, lazy } from "react";
import { Terminal as TerminalIcon } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { localTerminalEnabled } from "@/lib/feature-flags";
import { useStore, type Bot } from "@/state/store";

// ponytail: lazy so xterm (browser-only UMD) stays out of ComputerPanel's import graph until the tab opens
const TerminalPanel = lazy(() => import("./TerminalPanel").then((m) => ({ default: m.TerminalPanel })));

export function TerminalTabButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn("flex items-center gap-1.5 border-l border-hairline/40 px-2.5 py-1 text-[12.5px]", active ? "bg-control text-ink" : "text-ink-secondary hover:text-ink")}
    ><TerminalIcon size={13} />{t("computer.tab.terminal")}</button>
  );
}

export function LazyTerminalPanel({ bot }: { bot: Bot }) {
  const { state } = useStore();
  return (
    <Suspense fallback={null}>
      <TerminalPanel bot={bot} localEnabled={localTerminalEnabled(state.config)} />
    </Suspense>
  );
}
