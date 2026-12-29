// "Send feedback": a bug or an idea, sent to Chibitek's feedback intake
// (Stiki, platform atomic) and from there to the Mochii Feedback project.
// Opened from Help > Send Feedback / Report a Bug, the profile menu,
// Settings > General and the sidebar's Feedback button (src/lib/feedback.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import { Bug, Lightbulb, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { OPEN_FEEDBACK_EVENT, feedbackDescriptionFrom, feedbackEmailSeed, feedbackKindFrom, type FeedbackKind } from "@/lib/feedback";
import { useStore } from "@/state/store";

type Phase = "editing" | "sending" | "sent";

export function FeedbackDialog() {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("idea");
  const [description, setDescription] = useState("");
  const [email, setEmail] = useState("");
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [includeScreenshot, setIncludeScreenshot] = useState(true);
  const [includeDiagnostics, setIncludeDiagnostics] = useState(true);
  const [phase, setPhase] = useState<Phase>("editing");
  const [error, setError] = useState<string | null>(null);
  const openingRef = useRef(false);
  // A Private Bot conversation on screen: the screenshot starts unticked, so
  // its words are only sent to Chibitek if the person chooses to.
  const { state } = useStore();
  const privateOnScreen = state.bots.find((candidate) => candidate.id === state.selectedId)?.personal === true;
  const privateRef = useRef(privateOnScreen);
  privateRef.current = privateOnScreen;
  // The profile email from Settings, so Mochii can name who found the bug
  // instead of "anonymous". The field stays editable: clear it before
  // sending and no email goes with the report.
  const profileEmailRef = useRef(state.config?.profile?.email ?? "");
  profileEmailRef.current = state.config?.profile?.email ?? "";
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const show = useCallback(async (next: FeedbackKind, startText = "") => {
    if (openingRef.current) return;
    openingRef.current = true;
    // The picture is taken before the form renders, so it shows what the
    // person was looking at, not this dialog.
    let shot: string | null = null;
    try {
      shot = (await window.ogb?.captureFeedbackScreenshot?.()) ?? null;
    } catch {
      shot = null;
    }
    setKind(next);
    if (startText) setDescription(startText);
    setEmail((current) => feedbackEmailSeed(current, profileEmailRef.current));
    setScreenshot(shot);
    setIncludeScreenshot(Boolean(shot) && !privateRef.current);
    setIncludeDiagnostics(next === "bug");
    setPhase("editing");
    setError(null);
    setOpen(true);
    openingRef.current = false;
  }, []);

  useEffect(() => {
    const onEvent = (event: Event) => {
      const detail = (event as CustomEvent).detail;
      void show(feedbackKindFrom(detail), feedbackDescriptionFrom(detail));
    };
    window.addEventListener(OPEN_FEEDBACK_EVENT, onEvent);
    const offMenu = window.ogb?.onOpenFeedback?.((next) => void show(feedbackKindFrom(next)));
    return () => {
      window.removeEventListener(OPEN_FEEDBACK_EVENT, onEvent);
      offMenu?.();
    };
  }, [show]);

  useEffect(() => {
    if (open && phase === "editing") textareaRef.current?.focus();
  }, [open, phase]);

  const close = useCallback(() => {
    if (phase === "sending") return;
    setOpen(false);
    if (phase === "sent") {
      setDescription("");
      setEmail("");
    }
  }, [phase]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, close]);

  if (!open) return null;

  const send = async () => {
    if (phase !== "editing" || description.trim().length < 3 || !window.ogb?.submitFeedback) return;
    setPhase("sending");
    setError(null);
    try {
      await window.ogb.submitFeedback({
        type: kind,
        description,
        email: email.trim() || undefined,
        includeScreenshot: includeScreenshot && Boolean(screenshot),
        screenshotDataUrl: includeScreenshot ? screenshot : null,
        includeDiagnostics,
      });
      setPhase("sent");
    } catch (cause) {
      setError(t("feedback.error", { message: cause instanceof Error ? cause.message : String(cause) }));
      setPhase("editing");
    }
  };

  const kinds: Array<{ id: FeedbackKind; label: string; icon: React.ReactNode }> = [
    { id: "bug", label: t("feedback.kind.bug"), icon: <Bug size={14} /> },
    { id: "idea", label: t("feedback.kind.idea"), icon: <Lightbulb size={14} /> },
  ];

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4" onClick={close}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="feedback-title"
        onClick={(event) => event.stopPropagation()}
        className="animate-panel-in flex max-h-[85vh] w-full max-w-[520px] flex-col rounded-2xl border border-hairline/50 bg-panel shadow-2xl shadow-black/50"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline/30 px-5 py-4">
          <div>
            <h2 id="feedback-title" className="text-[16px] font-semibold text-ink">{t("feedback.title")}</h2>
            <p className="mt-0.5 text-[12.5px] text-ink-secondary">{t("feedback.subtitle")}</p>
          </div>
          <button type="button" onClick={close} className="rounded-md p-1 text-ink-secondary hover:bg-control hover:text-ink" aria-label={t("feedback.close")}>
            <X size={15} />
          </button>
        </div>

        {phase === "sent" ? (
          <div className="px-5 py-6" role="status">
            <p className="text-[14px] font-semibold text-ink">{t("feedback.sent.title")}</p>
            <p className="mt-1 text-[13px] text-ink-secondary">{t("feedback.sent.body")}</p>
          </div>
        ) : (
          <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-5 py-4">
            <div role="radiogroup" aria-label={t("feedback.kind.label")} className="flex gap-2">
              {kinds.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="radio"
                  aria-checked={kind === item.id}
                  onClick={() => {
                    setKind(item.id);
                    if (item.id === "bug") setIncludeDiagnostics(true);
                  }}
                  className={cn(
                    "flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px]",
                    kind === item.id ? "border-accent bg-accent/15 text-ink" : "border-hairline/50 text-ink-secondary hover:bg-raised/50",
                  )}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </div>

            <label className="flex flex-col gap-1 text-[13px] text-ink">
              {kind === "bug" ? t("feedback.description.bug") : t("feedback.description.idea")}
              <textarea
                ref={textareaRef}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                rows={6}
                maxLength={8000}
                placeholder={kind === "bug" ? t("feedback.placeholder.bug") : t("feedback.placeholder.idea")}
                className="min-h-[120px] w-full resize-y rounded-lg border border-hairline/40 bg-inset px-3 py-2 text-[13px] text-ink focus:border-hairline focus:outline-none"
              />
            </label>

            <label className="flex flex-col gap-1 text-[13px] text-ink">
              {t("feedback.email.label")}
              <input
                type="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                autoComplete="email"
                className="w-full rounded-lg border border-hairline/40 bg-inset px-3 py-1.5 text-[13px] text-ink focus:border-hairline focus:outline-none"
              />
              <span className="text-[12px] text-ink-secondary">{t("feedback.email.hint")}</span>
            </label>

            <label className={cn("flex items-start gap-2 text-[13px]", screenshot ? "text-ink" : "text-ink-secondary")}>
              <input
                type="checkbox"
                className="mt-0.5"
                checked={includeScreenshot && Boolean(screenshot)}
                disabled={!screenshot}
                onChange={(event) => setIncludeScreenshot(event.target.checked)}
              />
              <span className="flex flex-col gap-1.5">
                {screenshot ? t("feedback.screenshot.label") : t("feedback.screenshot.unavailable")}
                {screenshot && includeScreenshot && (
                  <img src={screenshot} alt={t("feedback.screenshot.alt")} className="max-h-28 w-auto self-start rounded-md border border-hairline/50" />
                )}
              </span>
            </label>

            <label className="flex items-start gap-2 text-[13px] text-ink">
              <input type="checkbox" className="mt-0.5" checked={includeDiagnostics} onChange={(event) => setIncludeDiagnostics(event.target.checked)} />
              <span className="flex flex-col">
                {t("feedback.diagnostics.label")}
                <span className="text-[12px] text-ink-secondary">{t("feedback.diagnostics.hint")}</span>
              </span>
            </label>

            {error && <p role="alert" className="text-[12.5px] text-danger">{error}</p>}
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-hairline/30 px-5 py-3">
          {phase === "sent" ? (
            <button type="button" onClick={close} className="rounded-lg bg-accent px-4 py-1.5 text-[13px] font-medium text-white">
              {t("feedback.close")}
            </button>
          ) : (
            <>
              <button type="button" onClick={close} disabled={phase === "sending"} className="ui-button">
                {t("feedback.cancel")}
              </button>
              <button
                type="button"
                onClick={() => void send()}
                disabled={phase === "sending" || description.trim().length < 3}
                className="rounded-lg bg-accent px-4 py-1.5 text-[13px] font-medium text-white disabled:opacity-50"
              >
                {phase === "sending" ? t("feedback.sending") : t("feedback.send")}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
