// The quiet lines above a chat's messages: the thread the person opened is
// gone, and the engine-switch banner (src/lib/engine-switch.ts), one line in
// the thread whose turn moved to another engine, naming the new engine and
// when the old one resets. The banner fades by itself, can be closed, never
// takes focus and is announced politely; Settings > Engines and tiers turns
// it off on this computer. Under it, the catch-up line after the person moves
// the thread to another engine (src/lib/model-catch-up.ts).
import { useEffect, useState, useSyncExternalStore } from "react";
import { Loader2, X } from "lucide-react";

import { useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import {
  ENGINE_SWITCH_BANNER_EVENT, clearEngineSwitch, currentEngineSwitch, engineSwitchBannerOn, engineSwitchText, subscribeEngineSwitch,
  type EngineSwitchNotice,
} from "@/lib/engine-switch";
import {
  CATCH_UP_DONE_MS, advanceModelCatchUp, clearModelCatchUp, modelCatchUps, subscribeModelCatchUp, type ModelCatchUp,
} from "@/lib/model-catch-up";

const line = "mb-2 rounded-lg border border-hairline/40 bg-panel px-3 py-2 text-[13px] text-ink-secondary";

export function EngineSwitchBannerLine({ notice, onClose }: { notice: EngineSwitchNotice; onClose: () => void }) {
  return (
    <div className="w-full px-5">
      <div role="status" aria-live="polite" data-engine-switched className={`notice-fade flex items-start gap-2 ${line}`}>
        <span className="min-w-0 flex-1">{engineSwitchText(notice)}</span>
        <button type="button" onClick={onClose} aria-label={t("engineSwitch.dismiss")}
          className="-mr-1 shrink-0 rounded p-0.5 text-ink-secondary hover:bg-control hover:text-ink">
          <X size={13} aria-hidden />
        </button>
      </div>
    </div>
  );
}

const CATCH_UP_TEXT = { "ready": "model.catchUp.ready", "catching-up": "model.catchUp.catchingUp", "caught-up": "model.catchUp.done" } as const;

/** "Bringing Codex up to speed…" at the top of a thread the person just moved. */
export function ModelCatchUpLine({ entry, onClose }: { entry: ModelCatchUp; onClose: () => void }) {
  return (
    <div className="w-full px-5">
      <div role="status" aria-live="polite" data-model-catch-up={entry.phase}
        className={`flex items-start gap-2 ${entry.phase === "caught-up" ? "notice-fade " : ""}${line}`}>
        {entry.phase === "catching-up" && <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin" aria-hidden />}
        <span className="min-w-0 flex-1">{t(CATCH_UP_TEXT[entry.phase], { model: entry.model })}</span>
        <button type="button" onClick={onClose} aria-label={t("engineSwitch.dismiss")}
          className="-mr-1 shrink-0 rounded p-0.5 text-ink-secondary hover:bg-control hover:text-ink">
          <X size={13} aria-hidden />
        </button>
      </div>
    </div>
  );
}

/** This thread's catch-up line, moved along by its turn and faded once done. */
function useModelCatchUp(threadId: string, busy: boolean): ModelCatchUp | null {
  const entry = useSyncExternalStore(subscribeModelCatchUp, modelCatchUps, modelCatchUps).get(threadId) ?? null;
  useEffect(() => { advanceModelCatchUp(threadId, busy); }, [threadId, busy, entry?.at]);
  useEffect(() => {
    if (entry?.phase !== "caught-up") return;
    const timer = setTimeout(() => clearModelCatchUp(threadId, entry.at), CATCH_UP_DONE_MS);
    return () => clearTimeout(timer);
  }, [threadId, entry?.phase, entry?.at]);
  return entry;
}

/** The latest engine switch, if it belongs to `threadId` and the banner is on. */
function useEngineSwitch(threadId: string): EngineSwitchNotice | null {
  const notice = useSyncExternalStore(subscribeEngineSwitch, currentEngineSwitch, currentEngineSwitch);
  const [on, setOn] = useState(engineSwitchBannerOn);
  useEffect(() => {
    const changed = () => setOn(engineSwitchBannerOn());
    window.addEventListener(ENGINE_SWITCH_BANNER_EVENT, changed);
    return () => window.removeEventListener(ENGINE_SWITCH_BANNER_EVENT, changed);
  }, []);
  return on && notice?.threadId === threadId ? notice : null;
}

export function ChatNotices({ threadId, busy = false }: { threadId: string; busy?: boolean }) {
  const { state } = useStore();
  const engineSwitch = useEngineSwitch(threadId);
  const catchUp = useModelCatchUp(threadId, busy);
  return (
    <>
      {state.notice?.kind === "thread-gone" && (
        <div className="w-full px-5">
          <div role="status" className={line}>
            {state.notice.botName ? t("thread.goneShowing", { name: state.notice.botName }) : t("thread.gone")}
          </div>
        </div>
      )}
      {engineSwitch && <EngineSwitchBannerLine key={engineSwitch.at} notice={engineSwitch} onClose={() => clearEngineSwitch(engineSwitch.at)} />}
      {catchUp && <ModelCatchUpLine key={catchUp.at} entry={catchUp} onClose={() => clearModelCatchUp(threadId, catchUp.at)} />}
    </>
  );
}
