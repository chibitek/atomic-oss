// Sign in with the company Google account, the main path for Chibitek staff
// whose plan is Google Workspace with Gemini. One button does it all, using
// paths Atomic already has:
//   1. install Google's Antigravity engine (its pinned, checksummed download),
//   2. sign in to it with Google (the engine's own sign-in, for Gemini),
//   3. connect the same Google account (the Settings > Accounts connection),
//      asking only for name and email: Gmail, Calendar and Drive are each
//      turned on later, on their own, in Settings > Accounts,
//   4. a real test of Gemini (a fresh health probe of the engine).
// Nothing here stores a token: each step uses the existing routes, and only
// the Google sign-in page's URL gets the company domain as a hint (`hd`).
//
// The organisation's MDM profile decides how it shows (GoogleSignIn):
// required means setup cannot go on until the Google account is connected
// in the company domain (GoogleDomain); suggested makes it the first,
// highlighted step, and it can be skipped.
//
// When a Workspace has not turned Gemini on for Atomic, Gemini's sign-in
// fails: the screen says so plainly, names who to ask, and carries on with
// the Google account and free local AI, so the person is never stuck.
import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Loader2, LogIn } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { emailInDomain, withGoogleDomainHint } from "@/lib/setup-wizard";
import { api, useStore, type InstanceInfo } from "@/state/store";
import type { AccountConnectSession, AccountsStatus } from "../../../../shared/oauth-providers";
import { DoneLine, ErrorBox, openExternal, primaryButton, ProgressBar, secondaryButton, SUPPORT_EMAIL, useSetupJob, WhatIsThis } from "../parts";
import { planInstance } from "./ConnectStep";

export const ANTIGRAVITY_DRIVER = "antigravityAgent";

/** Gemini's own sign-in (Antigravity's "Sign in with Google"), started in the
 * app with the company domain as a hint. Resolves true once the engine says
 * it is signed in, false when the sign-in failed or ended. */
export function useGeminiSignIn(instanceId: string | undefined, domain: string | null) {
  const { refreshInstances } = useStore();
  const [state, setState] = useState<"idle" | "waiting" | "failed">("idle");
  const timer = useRef<number | null>(null);
  const stop = () => {
    if (timer.current !== null) window.clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);

  const start = useCallback(async () => {
    if (!instanceId) return;
    stop();
    setState("waiting");
    const base = `/api/instances/${encodeURIComponent(instanceId)}/auth`;
    try {
      const { auth } = await api<{ auth: { phase: string; flowId?: string | null; authorizationUrl?: string | null } }>(`${base}/start`, { method: "POST", body: "{}", timeoutMs: 120_000 });
      if (auth.phase === "succeeded") {
        await refreshInstances().catch(() => {});
        return;
      }
      if (!auth.flowId || !auth.authorizationUrl) throw new Error("no sign-in page");
      openExternal(withGoogleDomainHint(auth.authorizationUrl, domain));
      timer.current = window.setInterval(() => {
        void refreshInstances().catch(() => {});
        void api<{ auth: { phase: string } }>(`${base}/status?flowId=${encodeURIComponent(auth.flowId!)}`, { timeoutMs: 10_000 })
          .then(({ auth: next }) => {
            if (next.phase === "failed" || next.phase === "expired" || next.phase === "cancelled") {
              stop();
              setState("failed");
            }
          })
          .catch(() => {});
      }, 2_000);
    } catch {
      stop();
      setState("failed");
    }
  }, [instanceId, domain, refreshInstances]);

  return { state, start, reset: () => { stop(); setState("idle"); } };
}

/** The plain message when Gemini's sign-in does not work for this account. */
export function GeminiNotOn({ chibitek, onRetry, onContinueLocal }: { chibitek: boolean; onRetry: () => void; onContinueLocal?: () => void }) {
  return (
    <div role="alert" className="mt-3 rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5">
      <div className="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink">
        <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
        <span>{chibitek ? t("setup.google.geminiNotOnChibitek", { email: SUPPORT_EMAIL }) : t("setup.google.geminiNotOn")}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" onClick={onRetry} className={secondaryButton}>
          {t("setup.tryAgain")}
        </button>
        {onContinueLocal && (
          <button type="button" onClick={onContinueLocal} className={secondaryButton}>
            {t("setup.google.continueLocal")}
          </button>
        )}
      </div>
    </div>
  );
}

export type GoogleStage =
  | "start"
  | "installing"
  | "geminiSignIn"
  | "geminiOff"
  | "account"
  | "wrongDomain"
  | "testing"
  | "done"
  | "failed";

export function GoogleSignInView({
  stage,
  required,
  domain,
  accountEmail,
  geminiWorks,
  error,
  onStart,
  onRetryGemini,
  onSkipGemini,
  onUseOtherAccount,
  onSkip,
}: {
  stage: GoogleStage;
  required: boolean;
  domain: string | null;
  accountEmail?: string | null;
  /** Gemini passed its test; false when the Workspace has it turned off. */
  geminiWorks?: boolean;
  error?: string | null;
  onStart: () => void;
  onRetryGemini: () => void;
  onSkipGemini: () => void;
  onUseOtherAccount: () => void;
  /** Go on without Google: always offered, so a sign-in Google refuses
   * (an unverified app, a closed browser) is never a dead end. */
  onSkip?: () => void;
}) {
  const account = domain ? t("setup.google.useDomain", { domain }) : t("setup.google.useCompany");
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t("setup.google.intro")}</p>
      <p className="mt-1.5 text-[13px] font-medium text-ink">{account}</p>
      {required && <p className="mt-1.5 text-[12.5px] text-ink-secondary">{t("setup.google.required")}</p>}
      <div className="mt-4 rounded-xl border border-accent/40 bg-accent/5 p-3.5" data-stage={stage}>
        {stage === "start" && (
          <button type="button" onClick={onStart} className={cn(primaryButton, "w-full")}>
            <LogIn size={14} aria-hidden="true" />
            {t("setup.google.button")}
          </button>
        )}
        {stage === "installing" && <ProgressBar label={t("setup.google.installing")} />}
        {stage === "geminiSignIn" && (
          <p role="status" className="flex items-center gap-2 text-[13px] text-ink">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            {t("setup.google.geminiWaiting")}
          </p>
        )}
        {stage === "geminiOff" && <GeminiNotOn chibitek onRetry={onRetryGemini} onContinueLocal={onSkipGemini} />}
        {stage === "account" && (
          <>
            <p role="status" className="flex items-center gap-2 text-[13px] text-ink">
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              {t("setup.google.accountWaiting")}
            </p>
            {onSkip && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-[12.5px] text-ink-secondary">
                <span>{t("setup.google.stuckHint")}</span>
                <button type="button" onClick={onSkip} className={secondaryButton} data-google-continue-without>
                  {t("setup.google.continueWithout")}
                </button>
              </div>
            )}
          </>
        )}
        {stage === "wrongDomain" && (
          <div role="alert" className="rounded-xl border border-danger/25 bg-danger/10 px-3 py-2.5">
            <p className="text-[12.5px] leading-relaxed text-ink">{t("setup.google.wrongDomain", { domain: domain ?? "", email: accountEmail ?? "" })}</p>
            <button type="button" onClick={onUseOtherAccount} className={cn(secondaryButton, "mt-2")}>
              {t("setup.google.useOther")}
            </button>
          </div>
        )}
        {stage === "testing" && (
          <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
            <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            {t("setup.connect.testing", { name: "Gemini" })}
          </p>
        )}
        {stage === "done" && (
          <>
            <DoneLine>{t("setup.google.done", { email: accountEmail ?? "" })}</DoneLine>
            <p className="mt-1 text-[12.5px] text-ink-secondary">{geminiWorks ? t("setup.google.geminiReady") : t("setup.google.geminiLater")}</p>
          </>
        )}
        {stage === "failed" && (onSkip ? (
          <div role="alert" className="rounded-xl border border-warning/30 bg-warning/10 px-3 py-2.5" data-google-unavailable>
            <div className="flex items-start gap-2 text-[12.5px] leading-relaxed text-ink">
              <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
              <span>{t("setup.google.unavailable")}</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={onSkip} className={primaryButton}>{t("setup.continue")}</button>
              <button type="button" onClick={onStart} className={secondaryButton}>{t("setup.tryAgain")}</button>
            </div>
          </div>
        ) : <ErrorBox message={t("setup.error.failed")} detail={error} onRetry={onStart} />)}
      </div>
      <WhatIsThis>
        <p>{t("setup.google.what")}</p>
      </WhatIsThis>
    </div>
  );
}

function engineSignedIn(instance: InstanceInfo | undefined): boolean {
  return instance?.snapshot.state === "available" && instance.snapshot.authenticated !== false;
}

export function GoogleSignInStep({
  required,
  domain,
  onDone,
  onSkip,
}: {
  required: boolean;
  domain: string | null;
  /** Carry on without Google (see GoogleSignInView). */
  onSkip?: () => void;
  /** The Google account is connected in the right domain; `gemini` says whether Gemini passed its test. */
  onDone: (gemini: boolean) => void;
}) {
  const { state, refreshInstances } = useStore();
  const instance = planInstance(state.instances, ANTIGRAVITY_DRIVER);
  const [stage, setStage] = useState<GoogleStage>("start");
  const [email, setEmail] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [geminiWorks, setGeminiWorks] = useState(false);
  const gemini = useGeminiSignIn(instance?.instanceId, domain);
  const install = useSetupJob((finished) => {
    void refreshInstances().catch(() => {});
    if (finished.state === "succeeded") setStage("geminiSignIn");
    else setStage("geminiOff");
  });
  const accountTimer = useRef<number | null>(null);
  useEffect(() => () => {
    if (accountTimer.current !== null) window.clearInterval(accountTimer.current);
  }, []);

  // Gemini: start its sign-in once the engine is installed, and move on when
  // it is signed in or the sign-in failed.
  useEffect(() => {
    if (stage !== "geminiSignIn") return;
    if (engineSignedIn(instance)) {
      setGeminiWorks(true);
      setStage("account");
      return;
    }
    if (gemini.state === "idle") void gemini.start();
    if (gemini.state === "failed") setStage("geminiOff");
  }, [stage, instance, gemini]);

  const connectAccount = useCallback(async () => {
    setError(null);
    try {
      const started = await api<AccountConnectSession>("/api/accounts/connect", { method: "POST", body: JSON.stringify({ provider: "google" }) });
      if (started.url) openExternal(withGoogleDomainHint(started.url, domain));
      if (accountTimer.current !== null) window.clearInterval(accountTimer.current);
      accountTimer.current = window.setInterval(() => {
        void api<AccountConnectSession>(`/api/accounts/connect/${encodeURIComponent(started.id)}`).then((next) => {
          if (next.state === "waiting" || next.state === "finishing") return;
          if (accountTimer.current !== null) window.clearInterval(accountTimer.current);
          accountTimer.current = null;
          if (next.state !== "connected") {
            setError(next.error ?? next.state);
            setStage("failed");
            return;
          }
          setEmail(next.email ?? null);
          if (!emailInDomain(next.email, domain)) setStage("wrongDomain");
          else setStage("testing");
        }).catch((cause: unknown) => {
          if (accountTimer.current !== null) window.clearInterval(accountTimer.current);
          setError(cause instanceof Error ? cause.message : String(cause));
          setStage("failed");
        });
      }, 2_000);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      setStage("failed");
    }
  }, [domain]);

  useEffect(() => {
    if (stage === "account") void connectAccount();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  // The real test: a fresh health probe of Gemini's engine.
  useEffect(() => {
    if (stage !== "testing") return;
    if (!geminiWorks || !instance) {
      setStage("done");
      onDone(false);
      return;
    }
    void api<{ ok: boolean }>("/api/setup/engine-test", { method: "POST", body: JSON.stringify({ instanceId: instance.instanceId }), timeoutMs: 60_000 })
      .then((result) => {
        setGeminiWorks(result.ok);
        setStage("done");
        onDone(result.ok);
      })
      .catch(() => {
        setGeminiWorks(false);
        setStage("done");
        onDone(false);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage]);

  const start = () => {
    setError(null);
    gemini.reset();
    if (!instance) {
      // No Gemini engine in this workspace: the Google account still connects.
      setStage("account");
      return;
    }
    if (instance.snapshot.state !== "available") {
      setStage("installing");
      void install.start("engine-install", instance.instanceId);
      return;
    }
    setStage("geminiSignIn");
  };

  // A different account: remove the one in the wrong domain, then sign in again.
  const useOtherAccount = async () => {
    const status = await api<AccountsStatus>("/api/accounts").catch(() => null);
    const wrong = status?.providers.find((provider) => provider.id === "google")?.accounts.find((entry) => entry.email === email);
    if (wrong) await api(`/api/accounts/${encodeURIComponent(wrong.id)}`, { method: "DELETE" }).catch(() => {});
    setEmail(null);
    setStage("account");
  };

  return (
    <GoogleSignInView
      stage={stage}
      required={required}
      domain={domain}
      accountEmail={email}
      geminiWorks={geminiWorks}
      error={error}
      onStart={start}
      onRetryGemini={() => {
        gemini.reset();
        setStage(instance?.snapshot.state === "available" ? "geminiSignIn" : "installing");
        if (instance && instance.snapshot.state !== "available") void install.start("engine-install", instance.instanceId);
      }}
      onSkipGemini={() => {
        setGeminiWorks(false);
        setStage("account");
      }}
      onUseOtherAccount={() => void useOtherAccount()}
      onSkip={onSkip && (() => {
        if (accountTimer.current !== null) window.clearInterval(accountTimer.current);
        accountTimer.current = null;
        onSkip();
      })}
    />
  );
}
