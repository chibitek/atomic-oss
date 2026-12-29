// The setup wizard: one window that walks a person through everything Atomic
// needs, with no Terminal: who they are (the PAW interview), which AI plans they have,
// connecting each one, Atomic Engine, free local AI, API keys, Google and
// Microsoft accounts, a computer for bots, permissions, the iPhone, and Chibi.
//
// Every screen has Back, Skip for now and Finish later, a progress bar, and a
// "What is this?" expander. Escape is Finish later. Progress is saved to the
// workspace config after every step (config.onboarding.setup), so Finish
// later, a restart or a crash resumes where the person was, and Settings →
// Setup lists what is left. The decisions live in src/lib/setup-wizard.ts.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { ArrowLeft } from "lucide-react";
import { brand } from "@/lib/brand";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { completionPatch } from "@/lib/onboarding";
import {
  checklist,
  PLAN_CONNECTIONS,
  progressFraction,
  readProgress,
  resumeIndex,
  screenKey,
  screensFor,
  withStep,
  type PlanId,
  type Screen,
  type SetupProgress,
  type StepStatus,
  type WelcomeIdentity,
  welcomeIdentity,
} from "@/lib/setup-wizard";
import { setEmailGateDone } from "@/lib/welcome-gate";
import { api, useStore, type Bot, type InstanceInfo } from "@/state/store";
import { engineReady } from "../EngineLibrary";
import { stepLabel } from "./labels";
import { UNMANAGED_SETUP, type ManagedSetup } from "./managed";
import { primaryButton, SupportButton } from "./parts";
import { GoogleSignInStep } from "./steps/GoogleStep";
import { StikiSignInSettings } from "../StikiSignInSettings";
import { AccessStep } from "./steps/AccessStep";
import { AccountsStep } from "./steps/AccountsStep";
import { ApiKeysStep } from "./steps/ApiKeysStep";
import { AtomicEngineStep } from "./steps/AtomicEngineStep";
import { ChibiStep } from "./steps/ChibiStep";
import { ComputersStep } from "./steps/ComputersStep";
import { ConnectStep, planInstance } from "./steps/ConnectStep";
import { LocalAiStep } from "./steps/LocalAiStep";
import { PermissionsStep } from "./steps/PermissionsStep";
import { PhoneStep } from "./steps/PhoneStep";
import { PlansStep } from "./steps/PlansStep";
import { WelcomeStep } from "./steps/WelcomeStep";
import { AboutYouStep } from "./steps/AboutYouStep";
import { recommendedBotRoles } from "@/lib/bot-roles";
import { StarterBots } from "./steps/StarterBots";
import type { PawInterviewAnswers } from "../../../shared/paw";

/** Screens whose Continue waits for a real result; Skip for now is there
 * unless the organisation requires the step. */
function needsResult(screen: Screen): boolean {
  return screen.step === "connect" || screen.step === "google" || screen.step === "access";
}

/** Card width per screen: the plan grid and connect screens need the room. */
function screenWidth(screen: Screen): number {
  return screen.step === "plans" || screen.step === "apiKeys" ? 720 : screen.step === "welcome" || screen.step === "chibi" ? 560 : 620;
}

/** What is connected, for the "You're all set" summary. */
export function connectedNames(instances: readonly InstanceInfo[]): string[] {
  return [...new Set(instances.filter((instance) => !instance.managed && engineReady(instance)).map((instance) => instance.displayName))];
}

export function SetupWizard({
  chibi,
  managed = UNMANAGED_SETUP,
  desktop,
  initialStep,
  onClose,
}: {
  chibi: Bot | null;
  /** The organisation's MDM setup defaults (GoogleSignIn, GoogleDomain). */
  managed?: ManagedSetup;
  /** The desktop app's own window: the Mac-only steps show. */
  desktop: boolean;
  /** A screen key to open on (the Settings checklist's Continue). */
  initialStep?: string;
  /** "finished" hands over to the guided tour; "later" just closes. */
  onClose: (reason: "finished" | "later") => void;
}) {
  const { state, dispatch } = useStore();
  const record = state.config?.onboarding;
  const google = managed.googleSignIn;
  const required = google === "required";
  const [progress, setProgress] = useState<SetupProgress>(() => {
    const saved = readProgress(record);
    // A company Google account means Gemini; a example.invalid domain means Chibitek.
    if (!google) return saved;
    return {
      ...saved,
      picks: saved.picks?.length ? saved.picks : ["gemini"],
      chibitek: saved.chibitek ?? (managed.googleDomain === "example.invalid" ? true : undefined),
    };
  });
  const picks = progress.picks ?? [];
  const platform = desktop ? window.ogb?.platform : undefined;
  const screens = useMemo(() => screensFor({ picks, desktop, platform, google }), [picks, desktop, platform, google]);
  const [index, setIndex] = useState(() => {
    const saved = readProgress(record);
    const initial = screensFor({ picks: saved.picks?.length ? saved.picks : google ? ["gemini"] : [], desktop, platform: desktop ? window.ogb?.platform : undefined, google });
    // a required company sign-in not done yet always comes first
    if (required && saved.steps?.google !== "done") return 0;
    return resumeIndex(initial, saved, initialStep);
  });
  const screen = screens[Math.min(index, screens.length - 1)]!;
  const key = screenKey(screen);
  const [name, setName] = useState(state.config?.profile?.name ?? "");
  // Who signed in with chieOS (Stiki): first name, company and its logo.
  const [identity, setIdentity] = useState<WelcomeIdentity>({});
  useEffect(() => {
    const stiki = window.ogb?.stiki;
    if (!stiki) return;
    const apply = (signIn: { status: string; name?: string; orgName?: string | null } | null) => {
      const next = welcomeIdentity(signIn?.status === "signedIn" ? signIn : null, brand());
      setIdentity(next);
      if (next.firstName) setName((current) => current.trim() || next.firstName!);
      if (next.chibitek !== undefined) setProgress((current) => (current.chibitek === undefined ? { ...current, chibitek: next.chibitek } : current));
    };
    void stiki.state().then(apply).catch(() => {});
    return stiki.onState(apply);
  }, []);
  // The PAW interview (the "about" screen). Atomic already created
  // ~/workspace/PAW; the answers fill me/about-me.md.
  const [about, setAbout] = useState<PawInterviewAnswers>({});
  // Per-screen result: a connect screen's test passed, a model downloaded…
  const [results, setResults] = useState<Record<string, boolean>>({});
  const [saveFailed, setSaveFailed] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const closing = useRef(false);

  const persist = useCallback(
    async (next: SetupProgress, extra: Record<string, unknown> = {}) => {
      try {
        const config = await api("/api/config", {
          method: "PUT",
          body: JSON.stringify({ onboarding: { setup: next, ...extra } }),
          timeoutMs: 10_000,
        });
        dispatch({ type: "configStatus", config });
        setSaveFailed(false);
      } catch {
        // Not blocking: the step still moves on; the next save carries it.
        setSaveFailed(true);
      }
    },
    [dispatch],
  );

  // Move focus to the new screen's heading so VoiceOver reads where it is.
  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
  }, [key]);

  const result = (passed: boolean) => setResults((current) => (current[key] === passed ? current : { ...current, [key]: passed }));

  const go = (nextIndex: number, status?: StepStatus, update: Partial<SetupProgress> = {}) => {
    let next = { ...progress, ...update };
    if (status) next = withStep(next, screen, status);
    const target = screens[Math.max(0, Math.min(nextIndex, screens.length - 1))]!;
    next = { ...next, lastScreen: screenKey(target) };
    setProgress(next);
    setIndex(Math.max(0, Math.min(nextIndex, screens.length - 1)));
    void persist(next);
  };

  const finish = async () => {
    if (closing.current) return;
    closing.current = true;
    const next = { ...withStep(progress, screen, "done"), lastScreen: undefined };
    setEmailGateDone("submitted");
    onClose("finished");
    await persist(next, completionPatch().onboarding);
  };

  const later = async () => {
    if (closing.current) return;
    // a required company sign-in keeps setup open until it is done
    if (required && screen.step === "google") return;
    closing.current = true;
    const next: SetupProgress = { ...progress, lastScreen: key, ...(record?.completedAt ? {} : { deferredAt: new Date().toISOString() }) };
    onClose("later");
    await persist(next);
  };

  const continueFromWelcome = () => {
    const trimmed = name.trim();
    if (trimmed && trimmed !== state.config?.profile?.name) {
      void api("/api/config", { method: "PUT", body: JSON.stringify({ profile: { name: trimmed } }), timeoutMs: 10_000 })
        .then((config) => dispatch({ type: "configStatus", config }))
        .catch(() => setSaveFailed(true));
    }
    go(index + 1, "done");
  };

  /** Send the interview. Skip for now still sends who you are and whether
   * the chieOS sign-in is a Chibitek staff account, so PAW gets the right organization layer. */
  const sendInterview = (answers: PawInterviewAnswers, status: StepStatus) => {
    void api("/api/paw/interview", {
      method: "PUT",
      body: JSON.stringify({ ...answers, company: answers.company || identity.company, name: name.trim() || undefined, chibitek: progress.chibitek === true }),
      timeoutMs: 15_000,
    }).catch(() => setSaveFailed(true));
    go(index + 1, status, { foundationRoles: recommendedBotRoles(answers).map(role => role.id) });
  };

  const togglePick = (plan: PlanId) => {
    const has = picks.includes(plan);
    // "I'm not sure" stands alone; picking a plan clears it.
    let nextPicks = has ? picks.filter((entry) => entry !== plan) : [...picks, plan];
    if (!has && plan === "notSure") nextPicks = ["notSure", ...(picks.includes("apiKey") ? (["apiKey"] as PlanId[]) : [])];
    else if (!has && plan !== "apiKey") nextPicks = nextPicks.filter((entry) => entry !== "notSure");
    setProgress((current) => ({ ...current, picks: nextPicks }));
  };

  const primary = (() => {
    if (screen.step === "welcome") return { label: t("setup.continue"), onClick: continueFromWelcome, disabled: false };
    if (screen.step === "chibi") return { label: t("setup.finish"), onClick: () => void finish(), disabled: false };
    if (screen.step === "about") return { label: t("setup.continue"), onClick: () => sendInterview(about, "done"), disabled: false };
    const passed = results[key] === true;
    if (needsResult(screen)) return { label: t("setup.continue"), onClick: () => go(index + 1, "done"), disabled: !passed };
    const optionalWithResult = ["localAi", "apiKeys", "accounts", "computers", "permissions", "phone"].includes(screen.step);
    return { label: t("setup.continue"), onClick: () => go(index + 1, optionalWithResult && !passed ? "skipped" : "done"), disabled: false };
  })();

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest('[data-foundation-dialog]')) return;
    if (event.key === "Escape") {
      event.preventDefault();
      void later();
      return;
    }
    if (event.key !== "Tab" || !cardRef.current) return;
    const focusable = Array.from(
      cardRef.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), summary, [tabindex]:not([tabindex="-1"])'),
    ).filter((element) => element.getClientRects().length > 0);
    if (!focusable.length) return;
    const first = focusable[0]!;
    const last = focusable.at(-1)!;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  const fraction = progressFraction(index, screens.length);
  const logo = brand().logo;
  const title = screen.step === "welcome"
    ? identity.firstName ? t("setup.title.welcomeName", { name: identity.firstName }) : t("setup.title.welcome", { app: brand().name })
    : screen.step === "chibi"
      ? t("setup.chibi.allSet")
    : screen.step === "google" && managed.googleDomain
      ? t("setup.google.titleDomain", { domain: managed.googleDomain })
      : stepLabel(screen);
  const items = checklist(screens, withStep(progress, screen, "done"));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-app/90 p-3 backdrop-blur-md sm:p-8">
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="setup-wizard-title"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        data-setup-screen={key}
        className="welcome-card relative flex max-h-full w-full flex-col overflow-hidden rounded-2xl border border-hairline/40 bg-panel/95 shadow-[0_30px_80px_-28px_rgba(0,0,0,0.45),0_8px_24px_-12px_rgba(0,0,0,0.25)] outline-none backdrop-blur-xl"
        style={{ maxWidth: screenWidth(screen) }}
      >
        <div className="shrink-0 px-5 pt-5 sm:px-8 sm:pt-7">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              {logo && <img src={logo} alt="" width={32} height={32} className="h-8 w-8 object-contain" />}
              <span className="text-[12px] text-ink-secondary" aria-live="polite">
                {t("setup.progress", { current: index + 1, total: screens.length })}
              </span>
            </div>
            {required && screen.step === "google" ? (
              window.ogb?.quitApp && (
                <button type="button" onClick={() => void window.ogb?.quitApp?.()} className="text-[12px] text-ink-secondary transition-colors hover:text-ink">
                  {t("setup.quit")}
                </button>
              )
            ) : (
              <button type="button" onClick={() => void later()} className="text-[12px] text-ink-secondary transition-colors hover:text-ink">
                {t("setup.finishLater")}
              </button>
            )}
          </div>
          <div
            className="mt-3 h-1 overflow-hidden rounded-full bg-inset"
            role="progressbar"
            aria-label={t("setup.progressLabel")}
            aria-valuemin={1}
            aria-valuemax={screens.length}
            aria-valuenow={index + 1}
          >
            <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${Math.max(4, fraction * 100)}%` }} />
          </div>
          <h1 id="setup-wizard-title" ref={headingRef} tabIndex={-1} className="mt-5 text-[19px] font-semibold text-ink outline-none">
            {title}
          </h1>
        </div>

        <div key={key} className="min-h-0 flex-1 overflow-y-auto px-5 pb-2 pt-2 sm:px-8 [scrollbar-width:thin]">
          {screen.step === "google" && (
            <GoogleSignInStep required={required} domain={managed.googleDomain} onDone={() => result(true)} onSkip={() => go(index + 1, "skipped")} />
          )}
          {screen.step === "welcome" && (
            <WelcomeStep name={name} identity={identity} onName={setName} signIn={desktop && window.ogb?.stiki ? <StikiSignInSettings /> : undefined} />
          )}
          {screen.step === "access" && <AccessStep chibi={chibi} onSaved={result} />}
          {screen.step === "about" && <AboutYouStep answers={about} chibitek={progress.chibitek} company={identity.company} onChange={setAbout} />}
          {screen.step === "plans" && <PlansStep picks={picks} chibitek={progress.chibitek} onToggle={togglePick} />}
          {screen.step === "connect" && screen.plan && (
            <ConnectStep key={screen.plan} plan={screen.plan} chibitek={Boolean(progress.chibitek)} domain={managed.googleDomain} onTested={result} onSkip={() => go(index + 1, "skipped")} />
          )}
          {screen.step === "atomicEngine" && <AtomicEngineStep chibitek={progress.chibitek} onReady={() => result(true)} />}
          {screen.step === "localAi" && <LocalAiStep backupFor={picks.includes("gemini") ? "Gemini" : null} onReady={() => result(true)} />}
          {screen.step === "apiKeys" && <ApiKeysStep onSaved={() => result(true)} />}
          {screen.step === "accounts" && <AccountsStep sameAsGemini={picks.includes("gemini")} domain={managed.googleDomain} onConnected={() => result(true)} onSkip={() => go(index + 1, "skipped")} />}
          {screen.step === "computers" && <ComputersStep onReady={() => result(true)} onLater={() => go(index + 1, "skipped")} />}
          {screen.step === "permissions" && <PermissionsStep onGranted={() => result(true)} />}
          {screen.step === "phone" && <PhoneStep onPaired={() => { result(true); go(index + 1, "done"); }} onSkip={() => go(index + 1, "skipped")} />}
          {screen.step === "chibi" && <><StarterBots roleIds={progress.foundationRoles ?? ["assistant"]} /><ChibiStep chibi={chibi} connected={connectedNames(state.instances)} items={items} /></>}
          {saveFailed && <p role="status" className="mt-3 text-[12px] text-ink-secondary">{t("setup.saveFailed")}</p>}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-hairline/40 px-5 py-3.5 sm:px-8">
          {index > 0 ? (
            <button type="button" onClick={() => go(index - 1)} className="flex items-center gap-1 rounded-md px-2 py-1.5 text-[13px] text-ink-secondary transition-colors hover:bg-raised hover:text-ink">
              <ArrowLeft size={14} aria-hidden="true" />
              {t("setup.back")}
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {required && screen.step === "google" && <SupportButton />}
            {screen.step !== "welcome" && screen.step !== "chibi" && !(required && screen.step === "google") && (
              <button type="button" onClick={() => (screen.step === "about" ? sendInterview({}, "skipped") : go(index + 1, "skipped"))} className="rounded-md px-2.5 py-1.5 text-[13px] text-ink-secondary transition-colors hover:bg-raised hover:text-ink">
                {t("setup.skip")}
              </button>
            )}
            <button type="button" data-primary="" disabled={primary.disabled} onClick={primary.onClick} className={cn(primaryButton, "min-w-[120px]")}>
              {primary.label}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Which instance a connect screen tests; exported for the Settings checklist. */
export function planEngine(instances: readonly InstanceInfo[], plan: keyof typeof PLAN_CONNECTIONS): InstanceInfo | undefined {
  const driverKind = PLAN_CONNECTIONS[plan].driverKind;
  return driverKind ? planInstance(instances, driverKind) : undefined;
}
