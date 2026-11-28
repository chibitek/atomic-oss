// "This looks like a company document." Chibi asks before something that
// looks like a company document is kept in the person's Private Bot
// (shared/company-document.ts). Three answers: keep it private, move it to
// Chibi or another work bot, or cancel and leave it in the chat box.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { Bot } from "@/state/store";
import type { CompanyCheckVerdict } from "@/lib/company-document";
import { BotAvatar } from "./Avatar";

export interface CompanyDocumentDialogProps {
  verdict: CompanyCheckVerdict;
  /** Chibi, who asks; the Private Bot asks itself when Chibi is not here. */
  chibi?: Bot;
  /** Work bots the message can move to, Chibi first. */
  workBots: readonly Bot[];
  onKeep: () => void;
  onMove: (botId: string) => void;
  onCancel: () => void;
}

export function CompanyDocumentDialog(props: CompanyDocumentDialogProps) {
  const { onCancel } = props;
  const keepRef = useRef<HTMLButtonElement>(null);
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    keepRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        cancel.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-6" onMouseDown={(event) => event.target === event.currentTarget && onCancel()}>
      <CompanyDocumentCard {...props} keepRef={keepRef} />
    </div>,
    document.body,
  );
}

/** The card alone, for static rendering in tests. */
export function CompanyDocumentCard({ verdict, chibi, workBots, onKeep, onMove, onCancel, keepRef }: CompanyDocumentDialogProps & { keepRef?: React.Ref<HTMLButtonElement> }) {
  const [choosing, setChoosing] = useState(false);
  const first = workBots[0];
  const others = workBots.slice(1);
  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="company-doc-title"
      aria-describedby="company-doc-body"
      data-company-document-check
      className="w-full max-w-[460px] rounded-2xl border border-hairline/50 bg-panel p-5 shadow-2xl"
    >
      <div className="flex items-start gap-3">
        {chibi ? <BotAvatar bot={chibi} size={36} /> : null}
        <div className="min-w-0">
          {chibi ? <div className="text-[12px] font-medium text-ink-secondary">{t("companyDoc.speaker")}</div> : null}
          <h2 id="company-doc-title" className="text-[15px] font-semibold text-ink">{t("companyDoc.title")}</h2>
          <p id="company-doc-body" className="mt-1.5 text-[13px] leading-relaxed text-ink-secondary">{t("companyDoc.body")}</p>
          {verdict.items.length > 0 && (
            <p className="mt-2 truncate text-[12px] text-ink-secondary">{t("companyDoc.items", { items: verdict.items.join(", ") })}</p>
          )}
          {verdict.reasons.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-[12px] leading-relaxed text-ink-secondary">
              {verdict.reasons.slice(0, 3).map((reason) => <li key={reason}>{t(`companyDoc.reason.${reason}`)}</li>)}
            </ul>
          )}
        </div>
      </div>
      {choosing && others.length > 0 && (
        <div role="list" className="mt-3 flex max-h-48 flex-col gap-1 overflow-y-auto">
          {others.map((bot) => (
            <button key={bot.id} type="button" role="listitem" onClick={() => onMove(bot.id)}
              className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] text-ink hover:bg-raised">
              <BotAvatar bot={bot} size={20} />
              <span className="truncate">{bot.name}</span>
            </button>
          ))}
        </div>
      )}
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onCancel} className="rounded-xl px-4 py-2 text-[13px] text-ink-secondary hover:bg-raised hover:text-ink">
          {t("companyDoc.cancel")}
        </button>
        {others.length > 0 && !choosing && (
          <button type="button" onClick={() => setChoosing(true)} className="rounded-xl bg-control px-4 py-2 text-[13px] text-ink hover:bg-raised-hover">
            {t("companyDoc.moveTo")}
          </button>
        )}
        {first && (
          <button type="button" data-company-doc-move onClick={() => onMove(first.id)} className="rounded-xl bg-control px-4 py-2 text-[13px] text-ink hover:bg-raised-hover">
            {t("companyDoc.move", { bot: first.name })}
          </button>
        )}
        <button ref={keepRef} type="button" data-company-doc-keep onClick={onKeep} className={cn("rounded-xl bg-accent px-4 py-2 text-[13px] font-medium text-white")}>
          {t("companyDoc.keep")}
        </button>
      </div>
    </div>
  );
}
