// Chibi's hello in the first chat after setup: a greeting and three first
// tasks. Picking one puts it in the message box (nothing is sent until the
// person presses Send). Shown once; the hint list remembers it.
import { MessageSquareText } from "lucide-react";
import { appendComposerDraft } from "@/lib/drafts";
import { t } from "@/lib/i18n";
import { hintSeen, hintSeenPatch, type OnboardingStatus } from "@/lib/onboarding";
import type { LocaleKey } from "@/locales";

export const CHIBI_HELLO_HINT = "chibi.hello";
const SUGGESTIONS: LocaleKey[] = ["setup.hello.task1", "setup.hello.task2", "setup.hello.task3"];

/** Only Chibi, only once setup has finished, only until it is used or closed. */
export function chibiHelloDue(bot: { builtin?: string }, record: OnboardingStatus | undefined): boolean {
  return bot.builtin === "chibi" && Boolean(record?.completedAt) && !hintSeen(record, CHIBI_HELLO_HINT);
}

export function ChibiHello({
  name,
  draftId,
  record,
  save,
}: {
  /** The person's name, when they gave one. */
  name: string;
  draftId: string;
  record: OnboardingStatus | undefined;
  save: (patch: { onboarding: { hintsSeen: string[] } }) => void;
}) {
  const done = () => {
    const patch = hintSeenPatch(record, CHIBI_HELLO_HINT);
    if (patch) save(patch);
  };
  return (
    <section aria-label={t("setup.hello.label")} className="mt-2 w-full max-w-[420px] rounded-2xl border border-hairline/40 bg-card p-4 text-left">
      <p className="text-[14px] leading-relaxed text-ink">{name ? t("setup.hello.greetingName", { name }) : t("setup.hello.greeting")}</p>
      <ul className="mt-3 flex flex-col gap-2">
        {SUGGESTIONS.map((key) => (
          <li key={key}>
            <button
              type="button"
              onClick={() => {
                appendComposerDraft(draftId, t(key));
                done();
              }}
              className="flex w-full items-center gap-2 rounded-xl border border-hairline/50 bg-panel px-3 py-2 text-left text-[13px] text-ink transition-colors hover:bg-raised/50"
            >
              <MessageSquareText size={14} className="shrink-0 text-ink-secondary" aria-hidden="true" />
              {t(key)}
            </button>
          </li>
        ))}
      </ul>
      <button type="button" onClick={done} className="mt-3 text-[12px] text-ink-secondary hover:text-ink">
        {t("setup.hello.dismiss")}
      </button>
    </section>
  );
}
