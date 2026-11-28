// The main pane before there is a bot to show: Chibi's animated mark while
// Atomic starts, a spinner once it is connected but has no bots yet.
import { Loader2 } from "lucide-react";
import { brand } from "@/lib/brand";
import { t } from "@/lib/i18n";
import { AnimatedChibiMark } from "./AnimatedChibiMark";

export function StartingScreen({ connected, devHint = false }: { connected: boolean; devHint?: boolean }) {
  return (
    <main className="flex h-full min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-app text-ink-secondary">
      {connected ? <Loader2 size={20} className="animate-spin" /> : <AnimatedChibiMark size={100} />}
      <div className="text-[14px]" role="status">
        {connected ? t("app.noBotsYet") : t("app.starting", { app: brand().name })}
      </div>
      {/* the developer hint belongs to a checkout, never a packaged app */}
      {!connected && devHint && (
        <div className="text-[12px]">
          Start it with <code className="rounded bg-raised px-1.5 py-0.5">pnpm dev:server</code>
        </div>
      )}
    </main>
  );
}
