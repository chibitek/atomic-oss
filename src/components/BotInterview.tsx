// The "New bot" interview (shared/bot-interview.ts): one friendly question at
// a time, with choices and safe defaults, then a plain summary with Create
// and Change. On Create, Atomic writes the bot's instructions from the
// answers and creates the bot, its tools and its routines itself
// (src/lib/bot-interview.ts). The person never opens Settings or pastes text.
//
// Opened from + New bot, Create your Private Bot, and Chibi's card in chat
// (BotInterviewCard below). Every question can be skipped; an interview that
// is closed halfway is saved on this computer and picked up next time.
import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, CalendarDays, Check, Inbox, Loader2, Lock, MessageSquareText, PenLine, Search, Sparkles, Users, X } from "lucide-react";

import { api, useStore, type Bot } from "@/state/store";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import type { LocaleKey } from "@/locales";
import { openBotAction } from "@/lib/open-bot";
import { openExternalLink } from "@/lib/app-links";
import { announcePersonalBotChange } from "@/lib/personal-bot";
import { createFromInterview } from "@/lib/bot-interview";
import {
  BOT_INTERVIEW_PURPOSES, BOT_INTERVIEW_STEPS, BOT_INTERVIEW_TONES, NAME_MAX, defaultAnswers, draftKey, freeName,
  nameProblem, nameSuggestions, normalizeTime, parseDraft, sanitizeAnswers, validTime,
  type BotInterviewAnswers, type BotInterviewCardData, type BotInterviewContext, type BotInterviewMode,
  type BotInterviewPrefill, type BotInterviewPurpose, type BotInterviewStep, type BotInterviewTool,
} from "../../shared/bot-interview";
import type { AccountConnectSession } from "../../shared/oauth-providers";
import type { Message } from "@/state/store";

/** How the interview was opened. */
export interface BotInterviewLaunch {
  mode: BotInterviewMode;
  prefill?: BotInterviewPrefill;
  /** Chibi's card, to mark it done once the bot exists. */
  card?: { botId: string; threadId: string; messageId: string };
  /** The team (section) a + New bot from a team page belongs to. */
  section?: string;
}

const glass = "rounded-2xl border border-hairline/40 bg-card/80 backdrop-blur-xl backdrop-saturate-150";
const inputClass = "w-full rounded-xl border border-hairline/40 bg-inset px-3 py-2.5 text-[14px] text-ink placeholder:text-ink-secondary focus:border-accent/60 focus:outline-none disabled:opacity-50";
const primary = "inline-flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-[13.5px] font-semibold text-white transition-[filter,transform] hover:brightness-110 active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-50";
const secondary = "inline-flex items-center justify-center gap-2 rounded-xl border border-hairline/50 bg-control px-3 py-2 text-[13px] font-medium text-ink hover:bg-raised-hover disabled:cursor-not-allowed disabled:opacity-50";
const quiet = "rounded-lg px-2.5 py-1.5 text-[13px] text-ink-secondary hover:bg-raised/60 hover:text-ink disabled:opacity-50";

const QUESTIONS = BOT_INTERVIEW_STEPS.filter((step) => step !== "summary");

const PURPOSE_ICONS: Record<BotInterviewPurpose, typeof Sparkles> = {
  assistant: Sparkles, inbox: Inbox, calendar: CalendarDays, clients: Users, writing: PenLine, research: Search, other: MessageSquareText,
};
const PURPOSE_LABEL: Record<BotInterviewPurpose, LocaleKey> = {
  assistant: "botInterview.purpose.assistant", inbox: "botInterview.purpose.inbox", calendar: "botInterview.purpose.calendar",
  clients: "botInterview.purpose.clients", writing: "botInterview.purpose.writing", research: "botInterview.purpose.research",
  other: "botInterview.purpose.other",
};
const TONE_LABEL: Record<BotInterviewAnswers["tone"], LocaleKey> = {
  friendly: "botInterview.tone.friendly", direct: "botInterview.tone.direct", formal: "botInterview.tone.formal",
};
const TONE_EXAMPLE: Record<BotInterviewAnswers["tone"], LocaleKey> = {
  friendly: "botInterview.tone.friendlyExample", direct: "botInterview.tone.directExample", formal: "botInterview.tone.formalExample",
};
const ROUTINE_LABEL: Record<"morning" | "wrapUp" | "weekly", LocaleKey> = {
  morning: "botInterview.routines.morning", wrapUp: "botInterview.routines.wrapUp", weekly: "botInterview.routines.weekly",
};
const ROUTINE_HINT: Record<"morning" | "wrapUp" | "weekly", LocaleKey> = {
  morning: "botInterview.routines.morningHint", wrapUp: "botInterview.routines.wrapUpHint", weekly: "botInterview.routines.weeklyHint",
};
const NAME_PROBLEM: Record<NonNullable<ReturnType<typeof nameProblem>>, LocaleKey> = {
  empty: "botInterview.name.empty", tooLong: "botInterview.name.tooLong", reserved: "botInterview.name.reserved", taken: "botInterview.name.taken",
};

function weekdayName(day: number): string {
  // 2023-01-01 was a Sunday: day 0.
  return new Date(2023, 0, 1 + day).toLocaleDateString(undefined, { weekday: "long" });
}

function toolLabel(tool: BotInterviewTool): string {
  if (tool.kind === "account") return t(tool.name === "microsoft" ? "botInterview.tools.microsoft" : "botInterview.tools.google", { email: tool.detail ?? "" });
  if (tool.name === "mochii") return t("botInterview.tools.mochii");
  if (tool.name === "nexus") return t("botInterview.tools.nexus");
  return tool.name;
}

function readDraft(mode: BotInterviewMode) {
  try { return parseDraft(localStorage.getItem(draftKey(mode)), mode); } catch { return undefined; }
}
function writeDraft(mode: BotInterviewMode, value: unknown) {
  try { localStorage.setItem(draftKey(mode), JSON.stringify(value)); } catch { /* private window: no resume */ }
}
function clearDraft(mode: BotInterviewMode) {
  try { localStorage.removeItem(draftKey(mode)); } catch { /* nothing saved */ }
}

/** Mark Chibi's card done (or closed), so it shows the new bot. Best effort. */
async function settleCard(card: BotInterviewLaunch["card"], body: { status: "created"; createdBotId: string } | { status: "dismissed" }) {
  if (!card) return;
  await api(`/api/bots/${encodeURIComponent(card.botId)}/bot-interview-cards/${encodeURIComponent(card.messageId)}`, {
    method: "POST", body: JSON.stringify({ threadId: card.threadId, ...body }),
  }).catch(() => {});
}

export function BotInterviewDialog({ launch, onClose, onCreated, onAdvanced }: {
  launch: BotInterviewLaunch;
  onClose: () => void;
  /** "Set every option myself": the full editor, where the caller keeps it. */
  onAdvanced?: () => void;
  /** Called with the new bot instead of opening it (a team's member list). */
  onCreated?: (bot: Bot) => void;
}) {
  const { state, dispatch } = useStore();
  const mode = launch.mode;
  const [context, setContext] = useState<BotInterviewContext | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [answers, setAnswers] = useState<BotInterviewAnswers>(() => defaultAnswers(undefined, launch.prefill));
  const [step, setStep] = useState<BotInterviewStep>("purpose");
  const [resumed, setResumed] = useState(false);
  const [card, setCard] = useState(launch.card);
  const [nameText, setNameText] = useState(answers.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState<{ bot: Bot; warnings: string[] } | null>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const ready = useRef(false);

  const loadContext = useCallback(async () => {
    try {
      const next = await api<BotInterviewContext>(`/api/bot-interview/context?mode=${mode}`, { timeoutMs: 20_000 });
      setContext(next);
      setLoadError(false);
      return next;
    } catch {
      setLoadError(true);
      return null;
    }
  }, [mode]);

  // First load: the context, then a saved draft (unless Chibi opened a new card).
  useEffect(() => {
    let cancelled = false;
    void loadContext().then((loaded) => {
      if (cancelled) return;
      const offered = loaded ?? { tools: [] };
      const draft = readDraft(mode);
      const sameCard = !launch.card || (draft?.card && draft.card.messageId === launch.card.messageId);
      if (draft && sameCard && draft.step !== "purpose") {
        const restored = sanitizeAnswers(draft.answers, offered);
        setAnswers(restored);
        setNameText(restored.name);
        setStep(draft.step);
        setCard(draft.card ?? launch.card);
        setResumed(true);
      } else {
        const fresh = defaultAnswers(offered, launch.prefill);
        fresh.name = freeName(fresh.name, loaded?.takenNames ?? []);
        setAnswers(fresh);
        setNameText(fresh.name);
      }
      ready.current = true;
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save as they go, so closing the window never loses an answer.
  useEffect(() => {
    if (!ready.current || done) return;
    writeDraft(mode, { version: 1, mode, step, answers, ...(card ? { card } : {}), savedAt: Date.now() });
  }, [answers, step, card, mode, done]);

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) { event.preventDefault(); onClose(); }
    };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); if (previous?.isConnected) previous.focus(); };
  }, [busy, onClose]);

  const taken = context?.takenNames ?? [];
  const problem = nameProblem(nameText, taken);
  const index = BOT_INTERVIEW_STEPS.indexOf(step);
  const patch = (next: Partial<BotInterviewAnswers>) => setAnswers((current) => ({ ...current, ...next }));
  const go = (next: BotInterviewStep) => { setError(""); setStep(next); };
  const forward = () => go(BOT_INTERVIEW_STEPS[Math.min(index + 1, BOT_INTERVIEW_STEPS.length - 1)]!);
  const back = () => go(BOT_INTERVIEW_STEPS[Math.max(index - 1, 0)]!);

  const commitName = (): boolean => {
    if (problem) return false;
    patch({ name: nameText.trim() });
    return true;
  };
  const next = () => {
    if (step === "name" && !commitName()) return;
    forward();
  };
  /** Skip: a safe default for an open question, then on. */
  const skip = () => {
    const defaults = defaultAnswers(context ?? undefined, launch.prefill);
    // A choice already made (purpose, tone) stands: there is always one.
    if (step === "name") {
      const name = freeName(nameSuggestions(answers.purpose, taken)[0] ?? defaults.name, taken);
      setNameText(name);
      patch({ name });
    }
    if (step === "focus") patch({ focus: "" });
    if (step === "tools") patch({ tools: defaults.tools });
    if (step === "routines") patch({ routines: defaults.routines });
    forward();
  };

  const startOver = () => {
    clearDraft(mode);
    const fresh = defaultAnswers(context ?? undefined, launch.prefill);
    fresh.name = freeName(fresh.name, taken);
    setAnswers(fresh);
    setNameText(fresh.name);
    setResumed(false);
    go("purpose");
  };

  const create = async () => {
    if (busy || !context) return;
    const name = nameProblem(answers.name, taken) ? freeName(answers.name, taken) : answers.name;
    setBusy(true);
    setError("");
    dispatch({ type: "botCreationPending", on: true });
    try {
      const result = await createFromInterview<Bot>(api, { ...answers, name }, context, {
        mode, ownerName: state.config?.profile?.name, section: launch.section,
      });
      dispatch({ type: "botAdded", bot: result.bot });
      if (mode === "personal") announcePersonalBotChange();
      await settleCard(card, { status: "created", createdBotId: result.bot.id });
      clearDraft(mode);
      const warnings = result.warnings.map((warning) => t(warning === "accounts" ? "botInterview.done.accountsFailed" : "botInterview.done.routinesFailed"));
      if (onCreated) {
        onCreated(result.bot);
        onClose();
      } else if (warnings.length) {
        setDone({ bot: result.bot, warnings });
      } else {
        onClose();
        dispatch(openBotAction(result.bot));
      }
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : t("botInterview.createFailed"));
    } finally {
      dispatch({ type: "botCreationPending", on: false });
      setBusy(false);
    }
  };

  const title = mode === "personal" ? t("botInterview.titlePersonal") : t("botInterview.title");
  const questionNumber = Math.min(index + 1, QUESTIONS.length);
  const canNext = step !== "name" || !problem;
  const routineTimesValid = (["morning", "wrapUp", "weekly"] as const).every((key) => !answers.routines[key].on || validTime(answers.routines[key].time));

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-3 backdrop-blur-sm sm:p-5">
      <div ref={dialog} role="dialog" aria-modal="true" aria-label={title} aria-busy={busy} tabIndex={-1} data-bot-interview={mode}
        className={cn(glass, "flex max-h-[94dvh] w-full max-w-[560px] flex-col overflow-hidden bg-panel/95 shadow-2xl outline-none")}>
        <div className="flex shrink-0 items-start justify-between gap-3 px-5 pb-2 pt-4">
          <div className="min-w-0">
            <h2 className="text-[17px] font-semibold text-ink">{title}</h2>
            {!done && (
              <p className="mt-0.5 text-[12px] text-ink-secondary">
                {step === "summary" ? t("botInterview.summary.kicker") : t("botInterview.progress", { n: questionNumber, total: QUESTIONS.length })}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label={t("botInterview.closeSaved")} title={t("botInterview.closeSaved")}
            className="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-secondary hover:bg-control hover:text-ink disabled:opacity-40">
            <X size={18} aria-hidden />
          </button>
        </div>
        {!done && (
          <div className="mx-5 h-1 shrink-0 overflow-hidden rounded-full bg-inset" aria-hidden>
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.round(((index + 1) / BOT_INTERVIEW_STEPS.length) * 100)}%` }} />
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {resumed && step !== "summary" && !done && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-accent/10 px-3 py-2 text-[12.5px] text-ink">
              <span className="min-w-0 flex-1">{t("botInterview.resumed")}</span>
              <button type="button" onClick={startOver} className="text-[12.5px] font-medium text-accent hover:underline">{t("botInterview.startOver")}</button>
            </div>
          )}
          {loadError && !context && (
            <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-warning/10 px-3 py-2 text-[12.5px] text-ink">
              <span className="min-w-0 flex-1">{t("botInterview.loadFailed")}</span>
              <button type="button" onClick={() => void loadContext()} className={secondary}>{t("setup.tryAgain")}</button>
            </div>
          )}
          {done ? (
            <DoneView bot={done.bot} warnings={done.warnings} onOpen={() => { onClose(); dispatch(openBotAction(done.bot)); }} />
          ) : step === "purpose" ? (
            <PurposeStep answers={answers} patch={patch} mode={mode} onAdvanced={mode === "team" ? onAdvanced ?? (() => { onClose(); dispatch({ type: "toggleNewBot", open: true }); }) : undefined} />
          ) : step === "name" ? (
            <NameStep answers={answers} value={nameText} problem={problem} taken={taken} onChange={setNameText} onEnter={next} />
          ) : step === "focus" ? (
            <FocusStep answers={answers} patch={patch} onEnter={next} />
          ) : step === "tools" ? (
            <ToolsStep answers={answers} patch={patch} context={context} mode={mode} reload={loadContext} />
          ) : step === "routines" ? (
            <RoutinesStep answers={answers} patch={patch} timeZone={context?.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone} />
          ) : step === "tone" ? (
            <ToneStep answers={answers} patch={patch} />
          ) : (
            <SummaryStep answers={answers} context={context} mode={mode} onChange={go} />
          )}
          {error && <p role="alert" className="mt-3 rounded-xl bg-danger/10 px-3 py-2 text-[12.5px] text-ink">{t("botInterview.createFailedDetail", { error })}</p>}
        </div>
        {!done && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-hairline/40 px-5 py-3">
            {index > 0 && (
              <button type="button" onClick={back} disabled={busy} className={quiet}>
                <span className="inline-flex items-center gap-1"><ArrowLeft size={14} aria-hidden />{t("botInterview.back")}</span>
              </button>
            )}
            <div className="flex-1" />
            {step === "summary" ? (
              <>
                <button type="button" onClick={() => go("purpose")} disabled={busy} className={secondary}>{t("botInterview.summary.change")}</button>
                <button type="button" onClick={() => void create()} disabled={busy || !context} className={primary} data-bot-interview-create>
                  {busy ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <Check size={15} aria-hidden />}
                  {busy ? t("botInterview.creating") : t("botInterview.create")}
                </button>
              </>
            ) : (
              <>
                <button type="button" onClick={skip} disabled={busy} className={quiet} data-bot-interview-skip>{t("botInterview.skip")}</button>
                <button type="button" onClick={next} disabled={busy || !canNext || (step === "routines" && !routineTimesValid)} className={primary} data-bot-interview-next>
                  {t("botInterview.next")}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Question({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h3 className="text-[16px] font-semibold leading-snug text-ink">{title}</h3>
      {hint && <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{hint}</p>}
    </div>
  );
}

function PurposeStep({ answers, patch, mode, onAdvanced }: {
  answers: BotInterviewAnswers; patch: (next: Partial<BotInterviewAnswers>) => void; mode: BotInterviewMode; onAdvanced?: () => void;
}) {
  return (
    <div>
      <Question title={t(mode === "personal" ? "botInterview.purpose.questionPersonal" : "botInterview.purpose.question")} hint={t("botInterview.purpose.hint")} />
      <div role="radiogroup" aria-label={t("botInterview.purpose.question")} className="grid grid-cols-2 gap-2">
        {BOT_INTERVIEW_PURPOSES.map((purpose) => {
          const Icon = PURPOSE_ICONS[purpose];
          const on = answers.purpose === purpose;
          return (
            <button key={purpose} type="button" role="radio" aria-checked={on} onClick={() => patch({ purpose })}
              className={cn("flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left text-[13.5px] transition-colors",
                on ? "border-accent bg-accent/10 text-ink" : "border-hairline/50 bg-card text-ink-secondary hover:bg-raised/50 hover:text-ink")}>
              <Icon size={16} className={on ? "text-accent" : ""} aria-hidden />
              <span>{t(PURPOSE_LABEL[purpose])}</span>
            </button>
          );
        })}
      </div>
      <label className="mt-4 block text-[12.5px] font-medium text-ink-secondary">
        {t("botInterview.purpose.detailLabel")}
        <textarea value={answers.purposeDetail} maxLength={300} rows={2} onChange={(event) => patch({ purposeDetail: event.target.value })}
          placeholder={t("botInterview.purpose.detailPlaceholder")} className={cn(inputClass, "mt-1.5 resize-none")} />
      </label>
      {onAdvanced && (
        <button type="button" onClick={onAdvanced} className="mt-3 text-[12px] text-ink-secondary underline-offset-2 hover:text-ink hover:underline">
          {t("botInterview.advanced")}
        </button>
      )}
    </div>
  );
}

function NameStep({ answers, value, problem, taken, onChange, onEnter }: {
  answers: BotInterviewAnswers; value: string; problem: ReturnType<typeof nameProblem>; taken: string[];
  onChange: (name: string) => void; onEnter: () => void;
}) {
  const suggestions = nameSuggestions(answers.purpose, taken);
  return (
    <div>
      <Question title={t("botInterview.name.question")} hint={t("botInterview.name.hint")} />
      <input autoFocus value={value} maxLength={NAME_MAX} onChange={(event) => onChange(event.target.value.replace(/[\r\n]/g, ""))}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onEnter(); } }}
        aria-label={t("botInterview.name.question")} aria-invalid={Boolean(problem)} className={inputClass} />
      {problem && value.length > 0 && <p role="alert" className="mt-1.5 text-[12.5px] text-danger">{t(NAME_PROBLEM[problem])}</p>}
      {suggestions.length > 0 && (
        <div className="mt-3">
          <div className="text-[12px] text-ink-secondary">{t("botInterview.name.ideas")}</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {suggestions.map((name) => (
              <button key={name} type="button" onClick={() => onChange(name)}
                className={cn("rounded-full border px-3 py-1 text-[13px]", value.trim() === name ? "border-accent bg-accent/10 text-ink" : "border-hairline/50 bg-card text-ink-secondary hover:text-ink")}>
                {name}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function FocusStep({ answers, patch, onEnter }: { answers: BotInterviewAnswers; patch: (next: Partial<BotInterviewAnswers>) => void; onEnter: () => void }) {
  return (
    <div>
      <Question title={t("botInterview.focus.question")} hint={t("botInterview.focus.hint")} />
      <input autoFocus value={answers.focus} maxLength={600} onChange={(event) => patch({ focus: event.target.value })}
        onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); onEnter(); } }}
        aria-label={t("botInterview.focus.question")} placeholder={t("botInterview.focus.placeholder")} className={inputClass} />
    </div>
  );
}

/** Connect a Google or Microsoft account without leaving the interview. A
 * refused or abandoned sign-in is never a dead end: it says so plainly and
 * the person carries on. */
function useAccountConnect(onConnected: () => void) {
  const [state, setState] = useState<{ provider: "google" | "microsoft"; phase: "waiting" | "failed"; url?: string } | null>(null);
  const timer = useRef<number | null>(null);
  const stop = () => { if (timer.current !== null) window.clearInterval(timer.current); timer.current = null; };
  useEffect(() => stop, []);
  const start = async (provider: "google" | "microsoft") => {
    stop();
    setState({ provider, phase: "waiting" });
    try {
      const session = await api<AccountConnectSession>("/api/accounts/connect", { method: "POST", body: JSON.stringify({ provider }) });
      setState({ provider, phase: "waiting", url: session.url });
      if (session.url) await openExternalLink(session.url);
      timer.current = window.setInterval(() => {
        void api<AccountConnectSession>(`/api/accounts/connect/${encodeURIComponent(session.id)}`).then((next) => {
          if (next.state === "waiting" || next.state === "finishing") return;
          stop();
          if (next.state === "connected") { setState(null); onConnected(); }
          else setState({ provider, phase: "failed" });
        }).catch(() => { stop(); setState({ provider, phase: "failed" }); });
      }, 2_000);
    } catch {
      setState({ provider, phase: "failed" });
    }
  };
  const cancel = () => { stop(); setState(null); };
  return { state, start, cancel };
}

function ToolsStep({ answers, patch, context, mode, reload }: {
  answers: BotInterviewAnswers; patch: (next: Partial<BotInterviewAnswers>) => void; context: BotInterviewContext | null;
  mode: BotInterviewMode; reload: () => Promise<BotInterviewContext | null>;
}) {
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [signInFailed, setSignInFailed] = useState<string | null>(null);
  const tools = context?.tools ?? [];
  const toggle = (id: string, on: boolean) => patch({ tools: on ? [...new Set([...answers.tools, id])] : answers.tools.filter((tool) => tool !== id) });
  const account = useAccountConnect(() => {
    void reload().then((next) => {
      // pick the account that was just connected
      const fresh = next?.tools.filter((tool) => tool.kind === "account" && tool.status === "ready").map((tool) => tool.id) ?? [];
      patch({ tools: [...new Set([...answers.tools, ...fresh])] });
    });
  });
  // A sign-in bridge (Mochii, Nexus) signs in through the browser; the test
  // waits for the person, then the tool counts as connected.
  const signIn = async (tool: BotInterviewTool) => {
    setSigningIn(tool.id);
    setSignInFailed(null);
    try {
      const result = await api<{ ok: boolean; notice?: string }>(`/api/mcp/servers/${encodeURIComponent(tool.id.slice("mcp:".length))}/test?connect=1`, { method: "POST", timeoutMs: 200_000 });
      // The server's own calm "not turned on for your company yet": the
      // context now lists the tool with that notice, nothing failed.
      if (!result.ok && result.notice) { await reload(); return; }
      if (!result.ok) throw new Error("not connected");
      await reload();
      toggle(tool.id, true);
    } catch {
      setSignInFailed(tool.id);
    } finally {
      setSigningIn(null);
    }
  };
  const providers = context?.accountProviders ?? [];
  const hasAccount = (provider: string) => tools.some((tool) => tool.kind === "account" && tool.name === provider);
  const missingProviders = providers.filter((provider) => !hasAccount(provider));
  return (
    <div>
      <Question title={t("botInterview.tools.question")} hint={t(mode === "personal" ? "botInterview.tools.hintPersonal" : "botInterview.tools.hint")} />
      {!context && <p className="text-[13px] text-ink-secondary">{t("botInterview.loading")}</p>}
      {context && tools.length === 0 && missingProviders.length === 0 && (
        <p className="rounded-xl bg-inset px-3 py-2.5 text-[13px] text-ink-secondary">{t("botInterview.tools.none")}</p>
      )}
      <div className="flex flex-col gap-2">
        {tools.map((tool) => {
          const unavailable = tool.status === "unavailable";
          const checked = !unavailable && answers.tools.includes(tool.id);
          return (
            <div key={tool.id} className={cn("flex flex-wrap items-center gap-3 rounded-xl border border-hairline/40 bg-card px-3 py-2.5", unavailable && "opacity-70")}>
              <label className="flex min-w-0 flex-1 items-center gap-2.5 text-[13.5px] text-ink">
                {unavailable ? <Lock size={15} className="shrink-0 text-ink-secondary" aria-hidden /> : (
                  <input type="checkbox" checked={checked} onChange={(event) => toggle(tool.id, event.target.checked)} className="size-4 shrink-0 accent-[var(--color-accent,currentColor)]" />
                )}
                <span className="min-w-0">
                  <span className="block truncate">{toolLabel(tool)}</span>
                  {unavailable && <span className="block text-[12px] leading-relaxed text-ink-secondary">{tool.reason || t("botInterview.tools.notYet")}</span>}
                  {tool.status === "signIn" && <span className="block text-[12px] text-ink-secondary">{signInFailed === tool.id ? t("botInterview.tools.signInFailed") : t("botInterview.tools.needsSignIn")}</span>}
                </span>
              </label>
              {tool.status === "signIn" && tool.kind === "mcp" && (
                <button type="button" onClick={() => void signIn(tool)} disabled={signingIn !== null} className={secondary}>
                  {signingIn === tool.id && <Loader2 size={14} className="animate-spin" aria-hidden />}
                  {signingIn === tool.id ? t("botInterview.tools.signingIn") : t("botInterview.tools.signIn")}
                </button>
              )}
              {tool.status === "signIn" && tool.kind === "account" && (
                <button type="button" onClick={() => void account.start(tool.name === "microsoft" ? "microsoft" : "google")} disabled={account.state !== null} className={secondary}>
                  {t("botInterview.tools.signIn")}
                </button>
              )}
            </div>
          );
        })}
        {missingProviders.map((provider) => (
          <div key={provider} className="flex flex-wrap items-center gap-3 rounded-xl border border-dashed border-hairline/60 px-3 py-2.5">
            <span className="min-w-0 flex-1 text-[13.5px] text-ink-secondary">{t(provider === "microsoft" ? "botInterview.tools.connectMicrosoftHint" : "botInterview.tools.connectGoogleHint")}</span>
            <button type="button" onClick={() => void account.start(provider)} disabled={account.state !== null} className={secondary}>
              {t(provider === "microsoft" ? "botInterview.tools.connectMicrosoft" : "botInterview.tools.connectGoogle")}
            </button>
          </div>
        ))}
      </div>
      {account.state?.phase === "waiting" && (
        <div role="status" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-inset px-3 py-2.5 text-[12.5px] text-ink">
          <Loader2 size={14} className="animate-spin text-ink-secondary" aria-hidden />
          <span className="min-w-0 flex-1">{t("botInterview.tools.waiting")}</span>
          {account.state.url && <button type="button" onClick={() => void openExternalLink(account.state!.url!)} className={quiet}>{t("accounts.openAgain")}</button>}
          <button type="button" onClick={account.cancel} className={quiet}>{t("botInterview.tools.continueWithout")}</button>
        </div>
      )}
      {account.state?.phase === "failed" && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-warning/10 px-3 py-2.5 text-[12.5px] text-ink">
          <span className="min-w-0 flex-1">{t(account.state.provider === "microsoft" ? "botInterview.tools.microsoftUnavailable" : "botInterview.tools.googleUnavailable")}</span>
          <button type="button" onClick={account.cancel} className={secondary}>{t("botInterview.continue")}</button>
        </div>
      )}
      <p className="mt-3 text-[12px] text-ink-secondary">{t("botInterview.tools.later")}</p>
    </div>
  );
}

function TimeField({ value, onChange, label }: { value: string; onChange: (time: string) => void; label: string }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const invalid = !validTime(text) && normalizeTime(text) === undefined;
  return (
    <span className="inline-flex flex-col">
      <input type="time" value={validTime(text) ? text : ""} aria-label={label} aria-invalid={invalid}
        onChange={(event) => { setText(event.target.value); const time = normalizeTime(event.target.value); if (time) onChange(time); }}
        onBlur={() => { const time = normalizeTime(text); if (time) { setText(time); onChange(time); } }}
        className="rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink focus:border-accent/60 focus:outline-none" />
      {invalid && <span role="alert" className="mt-1 text-[11.5px] text-danger">{t("botInterview.routines.badTime")}</span>}
    </span>
  );
}

function RoutinesStep({ answers, patch, timeZone }: { answers: BotInterviewAnswers; patch: (next: Partial<BotInterviewAnswers>) => void; timeZone: string }) {
  const set = (key: "morning" | "wrapUp" | "weekly", next: Partial<BotInterviewAnswers["routines"]["weekly"]>) =>
    patch({ routines: { ...answers.routines, [key]: { ...answers.routines[key], ...next } } });
  return (
    <div>
      <Question title={t("botInterview.routines.question")} hint={t("botInterview.routines.hint", { zone: timeZone })} />
      <div className="flex flex-col gap-2">
        {(["morning", "wrapUp", "weekly"] as const).map((key) => {
          const routine = answers.routines[key];
          return (
            <div key={key} className={cn("rounded-xl border px-3 py-2.5", routine.on ? "border-accent/50 bg-accent/5" : "border-hairline/40 bg-card")}>
              <label className="flex items-start gap-2.5">
                <input type="checkbox" checked={routine.on} onChange={(event) => set(key, { on: event.target.checked })} className="mt-0.5 size-4 shrink-0" />
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-medium text-ink">{t(ROUTINE_LABEL[key])}</span>
                  <span className="block text-[12px] text-ink-secondary">{t(ROUTINE_HINT[key])}</span>
                </span>
              </label>
              {routine.on && (
                <div className="mt-2 flex flex-wrap items-center gap-2 pl-6 text-[12.5px] text-ink-secondary">
                  {key === "weekly" ? (
                    <select value={answers.routines.weekly.day} aria-label={t("botInterview.routines.day")}
                      onChange={(event) => set("weekly", { day: Number(event.target.value) })}
                      className="rounded-lg border border-hairline/40 bg-inset px-2 py-1.5 text-[13px] text-ink">
                      {[1, 2, 3, 4, 5, 6, 0].map((day) => <option key={day} value={day}>{weekdayName(day)}</option>)}
                    </select>
                  ) : <span>{t("botInterview.routines.weekdays")}</span>}
                  <span>{t("botInterview.routines.at")}</span>
                  <TimeField value={routine.time} label={t(ROUTINE_LABEL[key])} onChange={(time) => set(key, { time })} />
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ToneStep({ answers, patch }: { answers: BotInterviewAnswers; patch: (next: Partial<BotInterviewAnswers>) => void }) {
  return (
    <div>
      <Question title={t("botInterview.tone.question")} />
      <div role="radiogroup" aria-label={t("botInterview.tone.question")} className="flex flex-col gap-2">
        {BOT_INTERVIEW_TONES.map((tone) => {
          const on = answers.tone === tone;
          return (
            <button key={tone} type="button" role="radio" aria-checked={on} onClick={() => patch({ tone })}
              className={cn("rounded-xl border px-3 py-2.5 text-left", on ? "border-accent bg-accent/10" : "border-hairline/50 bg-card hover:bg-raised/50")}>
              <span className="block text-[13.5px] font-medium text-ink">{t(TONE_LABEL[tone])}</span>
              <span className="mt-0.5 block text-[12.5px] italic text-ink-secondary">{t(TONE_EXAMPLE[tone])}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SummaryStep({ answers, context, mode, onChange }: {
  answers: BotInterviewAnswers; context: BotInterviewContext | null; mode: BotInterviewMode; onChange: (step: BotInterviewStep) => void;
}) {
  const tools = (context?.tools ?? []).filter((tool) => tool.status !== "unavailable" && answers.tools.includes(tool.id)).map(toolLabel);
  const routines = (["morning", "wrapUp", "weekly"] as const).filter((key) => answers.routines[key].on).map((key) =>
    key === "weekly"
      ? t("botInterview.summary.weekly", { day: weekdayName(answers.routines.weekly.day), time: answers.routines.weekly.time })
      : t(key === "morning" ? "botInterview.summary.morning" : "botInterview.summary.wrapUp", { time: answers.routines[key].time }));
  const rows: Array<{ step: BotInterviewStep; label: string; value: string }> = [
    { step: "name", label: t("botInterview.summary.name"), value: answers.name },
    { step: "purpose", label: t("botInterview.summary.purpose"), value: [t(PURPOSE_LABEL[answers.purpose]), answers.purposeDetail.trim()].filter(Boolean).join(": ") },
    { step: "focus", label: t("botInterview.summary.focus"), value: answers.focus.trim() || t("botInterview.summary.everything") },
    { step: "tools", label: t("botInterview.summary.tools"), value: tools.length ? tools.join(", ") : t("botInterview.summary.noTools") },
    { step: "routines", label: t("botInterview.summary.routines"), value: routines.length ? routines.join("; ") : t("botInterview.summary.noRoutines") },
    { step: "tone", label: t("botInterview.summary.tone"), value: t(TONE_LABEL[answers.tone]) },
  ];
  return (
    <div>
      <Question title={t("botInterview.summary.question", { name: answers.name })} hint={t(mode === "personal" ? "botInterview.summary.hintPersonal" : "botInterview.summary.hint")} />
      <dl className="divide-y divide-hairline/40 overflow-hidden rounded-xl border border-hairline/40 bg-card">
        {rows.map((row) => (
          <div key={row.step} className="flex items-start gap-3 px-3 py-2.5">
            <dt className="w-28 shrink-0 text-[12.5px] text-ink-secondary">{row.label}</dt>
            <dd className="min-w-0 flex-1 break-words text-[13.5px] text-ink">{row.value}</dd>
            <button type="button" onClick={() => onChange(row.step)} className="shrink-0 text-[12.5px] font-medium text-accent hover:underline">{t("botInterview.summary.changeOne")}</button>
          </div>
        ))}
      </dl>
    </div>
  );
}

function DoneView({ bot, warnings, onOpen }: { bot: Bot; warnings: string[]; onOpen: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-[15px] font-semibold text-ink">{t("botInterview.done.title", { name: bot.name })}</p>
      {warnings.map((warning) => <p key={warning} className="text-[13px] leading-relaxed text-ink-secondary">{warning}</p>)}
      <button type="button" onClick={onOpen} className={primary}>{t("botInterview.done.open", { name: bot.name })}</button>
    </div>
  );
}

/** Chibi's card in chat: start the interview, or open the bot it made. */
export function BotInterviewCard({ botId, threadId, message }: { botId: string; threadId: string; message: Message }) {
  const { state, dispatch } = useStore();
  const data = message.botInterview as BotInterviewCardData;
  const remoteClient = typeof window !== "undefined" && window.ogb?.remoteClient?.active === true;
  const created = data.createdBotId ? state.bots.find((bot) => bot.id === data.createdBotId) : undefined;
  const start = () => dispatch({ type: "openBotInterview", launch: { mode: data.mode, prefill: data.prefill, card: { botId, threadId, messageId: message.id } } });
  if (data.status === "created") {
    return (
      <div className={cn(glass, "my-1 flex max-w-md items-center gap-3 px-4 py-3")} data-bot-interview-card="created">
        <Check size={18} className="shrink-0 text-success" aria-hidden />
        <span className="min-w-0 flex-1 text-[13.5px] text-ink">{t("botInterview.card.created", { name: created?.name ?? data.createdBotName ?? "" })}</span>
        {created && <button type="button" onClick={() => dispatch(openBotAction(created))} className={secondary}>{t("botInterview.card.open")}</button>}
      </div>
    );
  }
  if (data.status === "dismissed") {
    return (
      <div className="my-1 flex max-w-md items-center gap-2 text-[12.5px] text-ink-secondary" data-bot-interview-card="dismissed">
        <span>{t("botInterview.card.dismissed")}</span>
        {!remoteClient && <button type="button" onClick={start} className="font-medium text-accent hover:underline">{t("botInterview.card.startAgain")}</button>}
      </div>
    );
  }
  return (
    <div className={cn(glass, "my-1 max-w-md px-4 py-3.5")} data-bot-interview-card="open">
      <div className="flex items-center gap-2 text-[14.5px] font-semibold text-ink"><Sparkles size={16} className="text-accent" aria-hidden />{t("botInterview.card.title")}</div>
      <p className="mt-1 text-[13px] leading-relaxed text-ink-secondary">{remoteClient ? t("botInterview.card.onComputer") : t("botInterview.card.body")}</p>
      {!remoteClient && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={start} className={primary}>{t("botInterview.card.start")}</button>
          <button type="button" onClick={() => void settleCard({ botId, threadId, messageId: message.id }, { status: "dismissed" })} className={quiet}>{t("botInterview.card.notNow")}</button>
        </div>
      )}
    </div>
  );
}
