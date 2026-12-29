// The pay-per-use notice (src/lib/pay-per-use.ts): a small floating card,
// bottom-right, when every subscription that could serve a turn is resting
// and Atomic has moved onto pay-per-use API keys. It is the only thing the
// app says about engines and billing, once per episode on this computer.
// "Keep going" (the default) only closes it; the other two stop spending
// until a subscription is back. Not modal: the chat keeps working under it.
import { useEffect, useRef, useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";

import { api, useStore } from "@/state/store";
import { t } from "@/lib/i18n";
import { pauseLabel, payPerUseBody, payPerUseScope } from "@/lib/pay-per-use";
import type { PayPerUseEpisode } from "../../shared/engine-tiers";

type Choice = "local" | "pause";

interface CardProps {
  episode: PayPerUseEpisode;
  busy: Choice | null;
  error: string | null;
  onKeepGoing: () => void;
  onChoose: (choice: Choice) => void;
}

export function PayPerUseNoticeCard({ episode, busy, error, onKeepGoing, onChoose }: CardProps) {
  const keepGoing = useRef<HTMLButtonElement>(null);
  // Take focus once, so Enter keeps going and Escape closes (on the Private
  // Bot's notice, it pauses instead of agreeing to spend); hand it back
  // to wherever the person was when the card goes.
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    keepGoing.current?.focus();
    return () => previous?.focus();
  }, []);
  const secondary = "flex items-center justify-center gap-1.5 rounded-lg bg-control px-3 py-1.5 text-[13px] text-ink hover:bg-raised-hover disabled:opacity-50";
  return (
    <div
      role="dialog"
      aria-modal="false"
      aria-labelledby="pay-per-use-title"
      aria-describedby="pay-per-use-body"
      data-pay-per-use-notice
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          // The Private Bot's notice asks before spending: closing it is not a yes.
          if (episode.scope === "personal") onChoose("pause");
          else onKeepGoing();
        }
      }}
      className="animate-panel-in fixed bottom-4 right-4 z-50 w-[340px] max-w-[calc(100vw-32px)] rounded-2xl border border-hairline/40 bg-panel/85 p-4 shadow-2xl shadow-black/40 backdrop-blur-xl backdrop-saturate-150"
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent" aria-hidden>
          <KeyRound size={14} />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="pay-per-use-title" className="text-[13.5px] font-semibold text-ink">{payPerUseScope(episode).title}</h2>
          <p id="pay-per-use-body" className="mt-1 text-[12.5px] leading-relaxed text-ink-secondary">{payPerUseBody(episode)}</p>
        </div>
      </div>
      {error && <p role="alert" className="mt-2 text-[12.5px] text-danger">{t("payPerUse.failed", { error })}</p>}
      <div className="mt-3 flex flex-col gap-1.5">
        <button
          ref={keepGoing}
          type="button"
          disabled={busy !== null}
          onClick={onKeepGoing}
          className="rounded-lg bg-accent px-3 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
        >
          {payPerUseScope(episode).keepGoing}
        </button>
        <div className="flex gap-1.5">
          <button type="button" disabled={busy !== null} onClick={() => onChoose("local")} className={`${secondary} flex-1`}>
            {busy === "local" && <Loader2 size={13} className="animate-spin" aria-hidden />}
            {t("payPerUse.useLocal")}
          </button>
          <button type="button" disabled={busy !== null} onClick={() => onChoose("pause")} className={`${secondary} flex-1`}>
            {busy === "pause" && <Loader2 size={13} className="animate-spin" aria-hidden />}
            {pauseLabel(episode)}
          </button>
        </div>
      </div>
    </div>
  );
}

/** App-level: shows the store's pay-per-use notice, if any. */
export function PayPerUseNotice() {
  const { state, dispatch } = useStore();
  const episode = state.payPerUseNotice;
  const [busy, setBusy] = useState<Choice | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setBusy(null);
    setError(null);
  }, [episode?.id]);
  if (!episode) return null;

  const choose = async (choice: Choice) => {
    setBusy(choice);
    setError(null);
    try {
      await api(`${payPerUseScope(episode).base}/${choice === "local" ? "local" : "pause"}`, { method: "POST" });
      // The server's own frame for this episode would close it too; do not
      // leave the card up waiting for it.
      dispatch({ type: "dismissPayPerUse" });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setBusy(null);
    }
  };
  return (
    <PayPerUseNoticeCard
      key={episode.id}
      episode={episode}
      busy={busy}
      error={error}
      onKeepGoing={() => {
        dispatch({ type: "dismissPayPerUse" });
        // Recorded so cheap background work (the Primary Bot sweep) may use
        // keys in this episode too; the card closes whatever the answer. On
        // the Private Bot's own notice this is the person's yes to their key.
        void api(`${payPerUseScope(episode).base}/keep-going`, { method: "POST" }).catch(() => undefined);
      }}
      onChoose={(choice) => void choose(choice)}
    />
  );
}
