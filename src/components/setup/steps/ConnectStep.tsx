// Step 3: connect one picked plan per screen. Three shapes:
// - an engine (Claude, ChatGPT, Gemini, Grok, Cursor, Kimi): install its app
//   in Atomic with one click, sign in inside Atomic, then a real test;
// - a plan key (Ollama Cloud, Qwen Coding Plan): paste the key, which goes
//   through the same provider-accounts path as Settings, then a real test;
// - OpenCode Go: the key, then the engine installs itself, then a test.
// The green check appears only after the test passes: a fresh health probe of
// the engine (installed and signed in), or a key test request.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Copy, Download, ExternalLink, Loader2, LogIn } from "lucide-react";
import { cn } from "@/lib/cn";
import { t } from "@/lib/i18n";
import { PLAN_CONNECTIONS, planOwnerChoice, type ConnectPlan } from "@/lib/setup-wizard";
import { setEngineOwner } from "@/lib/personal-bot";
import { Switch } from "../../SettingsPrimitives";
import type { LocaleKey } from "@/locales";
import { api, isElevationCancelled, useStore, type InstanceInfo } from "@/state/store";
import { ClaudeSignIn } from "../../ClaudeSignIn";
import { CodexDeviceSignIn } from "../../CodexDeviceSignIn";
import { CommandRow, EngineSetup, hostPlatform, installCommandFor } from "../../EngineSetup";
import { addProviderAccount, type ProviderRow } from "../../ProviderAccounts";
import { inputClass } from "../../onboarding/beats/shared";
import {
  DoneLine,
  ErrorBox,
  ExternalButton,
  jobErrorText,
  openExternal,
  primaryButton,
  ProgressBar,
  secondaryButton,
  ShowDetails,
  useSetupJob,
  WhatIsThis,
  type SetupJobView,
} from "../parts";
import { GeminiNotOn, useGeminiSignIn } from "./GoogleStep";
import { planName } from "./PlansStep";

// ── engine plans ──────────────────────────────────────────────────────

export type EnginePhase =
  | "checking"
  | "checkFailed"
  | "unavailable"
  | "notInstalled"
  | "installing"
  | "installFailed"
  | "needsSignIn"
  | "testing"
  | "tested"
  | "testFailed";

/** Which engine instance a plan connects: the workspace's own one for that
 * driver, never a Company instance or a second account. */
export function planInstance(instances: readonly InstanceInfo[], driverKind: string): InstanceInfo | undefined {
  const own = instances.filter((instance) => instance.driverKind === driverKind && !instance.managed && !instance.readOnly);
  return own.find((instance) => !instance.providerAccount) ?? own[0];
}

/** The screen's state from the engine's snapshot, the install job and the test. */
export function enginePhase(input: {
  loaded: boolean;
  instance: InstanceInfo | undefined;
  job: SetupJobView | null;
  test: "idle" | "running" | "passed" | "failed";
  /** The engine list could not be fetched at all. */
  checkFailed?: boolean;
}): EnginePhase {
  if (!input.loaded) return "checking";
  if (!input.instance) return input.checkFailed ? "checkFailed" : "unavailable";
  if (input.job?.kind === "engine-install" && input.job.state === "running") return "installing";
  if (input.instance.snapshot.state !== "available") {
    return input.job?.kind === "engine-install" && input.job.state === "failed" ? "installFailed" : "notInstalled";
  }
  if (input.instance.access !== "custom" && input.instance.snapshot.authenticated === false) return "needsSignIn";
  if (input.test === "passed") return "tested";
  if (input.test === "failed") return "testFailed";
  return "testing";
}

const INSTALL_PHASE_COPY: Record<string, LocaleKey> = {
  downloading: "setup.connect.phase.downloading",
  installing: "setup.connect.phase.installing",
  checking: "setup.connect.phase.checking",
};

export function EngineConnectView({
  name,
  phase,
  job,
  terminalCommand,
  onInstall,
  onRetryTest,
  onRecheck,
  signIn,
  testDetail,
  startError,
  windows = false,
  notOnWindows = false,
}: {
  name: string;
  phase: EnginePhase;
  /** Windows wording: PowerShell and Enter, not Terminal and Return. */
  windows?: boolean;
  /** Windows, and the vendor has no Windows CLI: say so instead of offering an install. */
  notOnWindows?: boolean;
  job?: SetupJobView | null;
  /** The vendor's own one-liner, offered only after the in-app install failed. */
  terminalCommand?: string | null;
  onInstall: () => void;
  onRetryTest: () => void;
  /** Check the engines again after the list could not be fetched. */
  onRecheck?: () => void;
  /** The install could not even be started (the server refused or did not answer). */
  startError?: string | null;
  /** The engine's own sign-in, for the needsSignIn phase. */
  signIn?: ReactNode;
  testDetail?: string | null;
}) {
  return (
    <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5" data-phase={phase}>
      {phase === "checking" && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t("setup.connect.checking", { name })}
        </p>
      )}
      {phase === "checkFailed" && <ErrorBox message={t("setup.connect.checkFailed", { name })} onRetry={onRecheck} />}
      {phase === "unavailable" && <p className="text-[13px] leading-relaxed text-ink-secondary">{t("setup.connect.unavailable", { name })}</p>}
      {phase === "notInstalled" && notOnWindows && (
        <p className="text-[13px] leading-relaxed text-ink-secondary">{t("setup.connect.notOnWindows", { name })}</p>
      )}
      {phase === "notInstalled" && !notOnWindows && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t(windows ? "setup.connect.installIntroWindows" : "setup.connect.installIntro", { name })}</p>
          <button type="button" onClick={onInstall} className={cn(primaryButton, "mt-3 w-full")}>
            <Download size={14} aria-hidden="true" />
            {t("setup.connect.install", { name })}
          </button>
          {startError && <ErrorBox message={t("setup.error.failed")} detail={startError} onRetry={onInstall} />}
        </>
      )}
      {phase === "installing" && (
        <>
          <ProgressBar
            label={t((INSTALL_PHASE_COPY[job?.phase ?? ""] ?? "setup.connect.phase.installing") as LocaleKey, { name })}
            received={job?.phase === "downloading" ? job.received : undefined}
            total={job?.phase === "downloading" ? job.total : undefined}
          />
          <ShowDetails detail={job?.detail} />
        </>
      )}
      {phase === "installFailed" && (
        <>
          <ErrorBox
            message={windows && job?.reason === "no-installer" ? t("setup.error.noInstallerWindows") : jobErrorText(job)}
            detail={job?.detail}
            onRetry={onInstall}
          />
          {terminalCommand && (
            <details className="mt-3 rounded-lg border border-hairline/40 bg-app px-2.5 py-2 text-[12px] text-ink-secondary">
              <summary className="cursor-pointer select-none outline-none hover:text-ink focus-visible:text-ink">
                {t(windows ? "setup.connect.terminalFallbackWindows" : "setup.connect.terminalFallback")}
              </summary>
              <p className="mt-2 leading-relaxed">{t(windows ? "setup.connect.terminalFallbackHelpWindows" : "setup.connect.terminalFallbackHelp")}</p>
              <CommandRow command={terminalCommand} actionLabel={t(windows ? "engineSetup.openInstallWindows" : "engineSetup.openInstall")} compact />
            </details>
          )}
        </>
      )}
      {phase === "needsSignIn" && (
        <>
          <p className="text-[13px] leading-relaxed text-ink">{t("setup.connect.signInIntro", { name })}</p>
          {signIn}
        </>
      )}
      {phase === "testing" && (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t("setup.connect.testing", { name })}
        </p>
      )}
      {phase === "tested" && <DoneLine>{t("setup.connect.tested", { name })}</DoneLine>}
      {phase === "testFailed" && <ErrorBox message={t("setup.connect.testFailed", { name })} detail={testDetail} onRetry={onRetryTest} />}
    </div>
  );
}

/** Grok, Cursor and Kimi: their own sign-in command, run inside Atomic. The
 * vendor's page opens in the browser; a code, when there is one, is shown. */
export function CliSignInView({
  name,
  job,
  startError,
  onStart,
  onCancel,
}: {
  name: string;
  job: SetupJobView | null;
  startError?: string | null;
  onStart: () => void;
  onCancel: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const running = job?.state === "running";
  return (
    <div className="mt-3">
      {!running && (
        <button type="button" onClick={onStart} className={cn(primaryButton, "w-full")}>
          <LogIn size={14} aria-hidden="true" />
          {job?.state === "failed" || job?.state === "cancelled" ? t("setup.connect.signInAgain") : t("setup.connect.signIn", { name })}
        </button>
      )}
      {running && !job.url && <ProgressBar label={t("setup.connect.signInStarting", { name })} />}
      {running && job.url && (
        <div className="space-y-2.5">
          <p className="text-[12.5px] leading-relaxed text-ink-secondary">{job.code ? t("setup.connect.signInWithCode") : t("setup.connect.signInBrowser")}</p>
          {job.code && (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-inset px-3 py-2">
              <code dir="ltr" aria-label={t("setup.connect.codeLabel")} className="select-all font-mono text-[17px] tracking-[0.2em] text-ink">{job.code}</code>
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(job.code!).then(() => setCopied(true)).catch(() => {});
                }}
                className={secondaryButton}
              >
                <Copy size={13} aria-hidden="true" />
                {copied ? t("engineSetup.copied") : t("engineSetup.copy")}
              </button>
            </div>
          )}
          <button type="button" onClick={() => openExternal(job.url!)} className={cn(primaryButton, "w-full")}>
            <ExternalLink size={14} aria-hidden="true" />
            {t("setup.connect.openSignIn")}
          </button>
          <p role="status" className="flex items-center gap-2 text-[12px] text-ink-secondary">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" />
            {t("setup.connect.waitingForSignIn")}
          </p>
          <button type="button" onClick={onCancel} className="text-[12px] text-ink-secondary hover:text-ink">
            {t("common.cancel")}
          </button>
        </div>
      )}
      {startError && <ErrorBox message={t("setup.error.failed")} detail={startError} />}
      {job && (job.state === "failed" || job.state === "cancelled") && job.reason !== undefined && <ErrorBox message={jobErrorText(job)} detail={job.detail} />}
    </div>
  );
}

function CliSignIn({ instanceId, name, onSignedIn }: { instanceId: string; name: string; onSignedIn: () => void }) {
  const { job, start, cancel, startError } = useSetupJob((finished) => {
    if (finished.state === "succeeded") onSignedIn();
  });
  return <CliSignInView name={name} job={job} startError={startError} onStart={() => void start("engine-login", instanceId)} onCancel={() => void cancel()} />;
}

/** Gemini: Antigravity's Google sign-in, with the company domain as a hint
 * and a plain message (and a way on) when the Workspace has it turned off. */
function GeminiConnectSignIn({ instanceId, chibitek, domain, onSkip }: { instanceId: string; chibitek: boolean; domain: string | null; onSkip?: () => void }) {
  const gemini = useGeminiSignIn(instanceId, domain);
  if (gemini.state === "failed") return <GeminiNotOn chibitek={chibitek} onRetry={() => void gemini.start()} onContinueLocal={onSkip} />;
  return (
    <div className="mt-3">
      {gemini.state === "waiting" ? (
        <p role="status" className="flex items-center gap-2 text-[13px] text-ink-secondary">
          <Loader2 size={14} className="animate-spin" aria-hidden="true" />
          {t("setup.google.geminiWaiting")}
        </p>
      ) : (
        <button type="button" onClick={() => void gemini.start()} className={cn(primaryButton, "w-full")}>
          <LogIn size={14} aria-hidden="true" />
          {domain ? t("setup.google.useDomain", { domain }) : t("setup.connect.signIn", { name: "Gemini" })}
        </button>
      )}
    </div>
  );
}

function EngineConnect({ plan, chibitek, domain, onTested, onSkip }: { plan: ConnectPlan; chibitek: boolean; domain: string | null; onTested: (passed: boolean) => void; onSkip?: () => void }) {
  const { state, refreshInstances } = useStore();
  const connection = PLAN_CONNECTIONS[plan];
  const [loaded, setLoaded] = useState(state.instances.length > 0);
  const [checkFailed, setCheckFailed] = useState(false);
  const [test, setTest] = useState<"idle" | "running" | "passed" | "failed">("idle");
  const [testDetail, setTestDetail] = useState<string | null>(null);
  const instance = planInstance(state.instances, connection.driverKind!);
  const name = planName(plan);
  const reported = useRef(onTested);
  reported.current = onTested;
  const { job, start, startError } = useSetupJob(() => void refreshInstances().catch(() => {}));

  const recheck = useCallback(() => {
    setCheckFailed(false);
    void refreshInstances()
      .then((ok) => setCheckFailed(!ok), () => setCheckFailed(true))
      .finally(() => setLoaded(true));
  }, [refreshInstances]);

  useEffect(() => {
    recheck();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runTest = useCallback(async () => {
    if (!instance) return;
    setTest("running");
    setTestDetail(null);
    try {
      const result = await api<{ ok: boolean; detail?: string }>("/api/setup/engine-test", {
        method: "POST",
        body: JSON.stringify({ instanceId: instance.instanceId }),
        timeoutMs: 60_000,
      });
      setTest(result.ok ? "passed" : "failed");
      setTestDetail(result.detail ?? null);
      reported.current(result.ok);
      if (!result.ok) void refreshInstances().catch(() => {});
    } catch (error) {
      setTest("failed");
      setTestDetail(error instanceof Error ? error.message : String(error));
      reported.current(false);
    }
  }, [instance, refreshInstances]);

  const phase = enginePhase({ loaded, instance, job, test, checkFailed });
  const windows = hostPlatform() === "win32";
  useEffect(() => {
    if (phase === "testing" && test === "idle") void runTest();
  }, [phase, test, runTest]);

  let signIn: ReactNode = null;
  if (instance && phase === "needsSignIn") {
    if (connection.signIn === "claude") signIn = <div className="mt-3"><ClaudeSignIn instanceId={instance.instanceId} /></div>;
    else if (connection.signIn === "codex") signIn = <div className="mt-3"><CodexDeviceSignIn instanceId={instance.instanceId} /></div>;
    else if (connection.signIn === "meta") signIn = <div className="mt-3"><CodexDeviceSignIn instanceId={instance.instanceId} provider="meta" /></div>;
    else if (connection.signIn === "cli") signIn = <CliSignIn instanceId={instance.instanceId} name={name} onSignedIn={() => void refreshInstances()} />;
    else if (plan === "gemini") signIn = <GeminiConnectSignIn instanceId={instance.instanceId} chibitek={chibitek} domain={domain} onSkip={onSkip} />;
    else signIn = <EngineSetup instance={instance} unframed className="mt-2" />;
  }

  return (
    <EngineConnectView
      name={name}
      phase={phase}
      job={job}
      terminalCommand={job?.reason === "no-installer" || job?.state === "failed" ? installCommandFor(instance?.install) : null}
      windows={windows}
      // a vendor command for macOS/Linux and none for Windows: no Windows CLI
      notOnWindows={windows && Boolean(instance?.install?.command) && !installCommandFor(instance?.install) && !instance?.install?.server && !instance?.install?.managed}
      onInstall={() => instance && void start("engine-install", instance.instanceId)}
      onRecheck={() => {
        setLoaded(false);
        recheck();
      }}
      startError={startError}
      onRetryTest={() => {
        setTest("idle");
        void refreshInstances().catch(() => {});
      }}
      signIn={signIn}
      testDetail={testDetail}
    />
  );
}

// ── plan keys ─────────────────────────────────────────────────────────

export type KeyPhase = "checking" | "entering" | "saving" | "rejected" | "unreachable" | "failed" | "installing" | "tested";

export function KeyConnectView({
  name,
  phase,
  value,
  onChange,
  onSave,
  keyUrl,
  signupUrl,
  error,
  job,
}: {
  name: string;
  phase: KeyPhase;
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  keyUrl?: string;
  signupUrl?: string;
  error?: string | null;
  job?: SetupJobView | null;
}) {
  if (phase === "tested") return <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5"><DoneLine>{t("setup.key.tested", { name })}</DoneLine></div>;
  if (phase === "checking") {
    return (
      <p role="status" className="mt-4 flex items-center gap-2 text-[13px] text-ink-secondary">
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        {t("setup.connect.checking", { name })}
      </p>
    );
  }
  if (phase === "installing") {
    return (
      <div className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5">
        <ProgressBar label={t("setup.connect.phase.installing", { name })} />
        <ShowDetails detail={job?.detail} />
      </div>
    );
  }
  const busy = phase === "saving";
  return (
    <form
      className="mt-4 rounded-xl border border-hairline/40 bg-card p-3.5"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <label htmlFor="setup-plan-key" className="text-[12px] font-medium text-ink-secondary">
        {t("setup.key.label", { name })}
      </label>
      <input
        id="setup-plan-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={value}
        disabled={busy}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("setup.key.placeholder")}
        className={cn("mt-1.5", inputClass)}
      />
      <div className="mt-2 flex flex-wrap gap-2">
        {keyUrl && <ExternalButton href={keyUrl} label={t("setup.key.getKey")} />}
        {signupUrl && <ExternalButton href={signupUrl} label={t("setup.key.noPlan")} />}
      </div>
      <button type="submit" disabled={!value.trim() || busy} className={cn(primaryButton, "mt-3 w-full")}>
        {busy && <Loader2 size={14} className="animate-spin" aria-hidden="true" />}
        {busy ? t("setup.key.testing") : t("setup.key.save")}
      </button>
      {phase === "rejected" && <ErrorBox message={t("setup.key.rejected", { name })} />}
      {phase === "unreachable" && <ErrorBox message={t("setup.key.unreachable")} />}
      {phase === "failed" && <ErrorBox message={t("setup.key.failed")} detail={error ?? job?.detail} />}
    </form>
  );
}

function KeyConnect({ plan, onTested }: { plan: ConnectPlan; onTested: (passed: boolean) => void }) {
  const { refreshInstances } = useStore();
  const connection = PLAN_CONNECTIONS[plan];
  const name = planName(plan);
  const [provider, setProvider] = useState<ProviderRow | null>(null);
  const [phase, setPhase] = useState<KeyPhase>("checking");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reported = useRef(onTested);
  reported.current = onTested;

  const finishWithTest = useCallback(async (instanceId: string) => {
    const result = await api<{ ok: boolean; detail?: string }>("/api/setup/engine-test", { method: "POST", body: JSON.stringify({ instanceId }), timeoutMs: 60_000 });
    if (result.ok) {
      setPhase("tested");
      reported.current(true);
    } else {
      setError(result.detail ?? null);
      setPhase("failed");
    }
  }, []);

  // OpenCode Go: the engine installs after its key is saved, then is tested.
  const currentInstance = useRef<string | null>(null);
  const installJob = useSetupJob((finished) => {
    void refreshInstances().catch(() => {});
    if (finished.state === "succeeded" && currentInstance.current) void finishWithTest(currentInstance.current).catch(() => setPhase("failed"));
    else setPhase("failed");
  });

  useEffect(() => {
    let live = true;
    void api<{ providers: ProviderRow[] }>("/api/provider-accounts", { timeoutMs: 10_000 })
      .then(async ({ providers }) => {
        if (!live) return;
        const row = providers.find((entry) => entry.id === connection.provider) ?? null;
        setProvider(row);
        const existing = row?.accounts.find((account) => account.keyConfigured);
        if (!existing) {
          setPhase("entering");
          return;
        }
        // Already connected: test what is saved.
        const verdict = await api<{ ok: boolean }>(`/api/provider-accounts/${encodeURIComponent(existing.instanceId)}/test`, { method: "POST", body: "{}" }).catch(() => ({ ok: false }));
        if (!live) return;
        if (verdict.ok) {
          setPhase("tested");
          reported.current(true);
        } else setPhase("entering");
      })
      .catch(() => live && setPhase("entering"));
    return () => {
      live = false;
    };
  }, [connection.provider]);

  const save = async () => {
    const key = value.trim();
    if (!key || !provider) return;
    setPhase("saving");
    setError(null);
    try {
      if (provider.keyTest) {
        const verdict = await api<{ ok: boolean; reason?: string }>("/api/keys/test", {
          method: "POST",
          body: JSON.stringify({ provider: provider.keyTest.provider, key, ...(provider.keyTest.url ? { url: provider.keyTest.url } : {}) }),
          timeoutMs: 30_000,
        });
        if (!verdict.ok) {
          setPhase(verdict.reason === "rejected" ? "rejected" : verdict.reason === "unreachable" ? "unreachable" : "failed");
          return;
        }
      }
      const created = await addProviderAccount(provider, provider.label, key);
      setValue("");
      await refreshInstances().catch(() => {});
      currentInstance.current = created.instanceId;
      if (connection.method === "engineAndKey") {
        setPhase("installing");
        await installJob.start("engine-install", created.instanceId);
        return;
      }
      if (provider.keyTest) {
        setPhase("tested");
        reported.current(true);
      } else await finishWithTest(created.instanceId);
    } catch (cause) {
      setError(isElevationCancelled(cause) ? null : cause instanceof Error ? cause.message : String(cause));
      setPhase(isElevationCancelled(cause) ? "entering" : "failed");
    }
  };

  return (
    <KeyConnectView
      name={name}
      phase={phase}
      value={value}
      onChange={(next) => {
        setValue(next);
        if (phase !== "entering" && phase !== "saving") setPhase("entering");
      }}
      onSave={() => void save()}
      keyUrl={provider?.keyUrl}
      signupUrl={provider?.signupUrl}
      error={error}
      job={installJob.job}
    />
  );
}

// ── the screen ────────────────────────────────────────────────────────

export function ConnectStep({
  plan,
  onTested,
  chibitek = false,
  domain = null,
  onSkip,
}: {
  plan: ConnectPlan;
  onTested: (passed: boolean) => void;
  chibitek?: boolean;
  /** The organisation's Google domain (MDM GoogleDomain), for the sign-in hint. */
  domain?: string | null;
  /** Move on without this plan (Gemini turned off for the Workspace). */
  onSkip?: () => void;
}) {
  const [ollamaWay, setOllamaWay] = useState<"cloud" | "local" | null>(null);
  const name = planName(plan);
  const connection = PLAN_CONNECTIONS[plan];
  const { state, refreshInstances } = useStore();
  const ownerChoice = planOwnerChoice(plan, chibitek);
  const [personal, setPersonal] = useState(ownerChoice.personal);
  // Once the plan's test passes, tag the account it connected: Company for
  // the Chibitek company-plan path, else what the person chose here. The tag
  // sits apart from the account and never touches its sign-in or key.
  const passed = useRef(false);
  const tagOwner = async (asPersonal: boolean) => {
    // Read the engines fresh: a key plan's account was only just added.
    const instances = await api<{ instances: InstanceInfo[] }>("/api/instances").then((listing) => listing.instances, () => state.instances);
    const instance = connection.method === "engine"
      ? planInstance(instances, connection.driverKind!)
      : instances.filter((candidate) => candidate.providerAccount?.provider === connection.provider).at(-1);
    if (instance && !instance.ownerLocked) await setEngineOwner(instance.instanceId, asPersonal ? "personal" : "company").catch(() => {});
    await Promise.resolve(refreshInstances()).catch(() => {});
  };
  const tested = (ok: boolean) => {
    passed.current = ok;
    if (ok && !(plan === "ollama" && ollamaWay === "local")) void tagOwner(personal);
    onTested(ok);
  };
  const togglePersonal = () => {
    const next = !personal;
    setPersonal(next);
    // Already connected: the choice applies now, not only on the next connect.
    if (passed.current) void tagOwner(next);
  };
  return (
    <div className="flex flex-col">
      <p className="text-[14px] leading-relaxed text-ink-secondary">{t(`setup.plan.${plan}.connect` as LocaleKey)}</p>
      {plan === "ollama" ? (
        <>
          <div role="radiogroup" aria-label={t("setup.ollama.question")} className="mt-4 grid grid-cols-2 gap-2">
            {(["cloud", "local"] as const).map((way) => (
              <button
                key={way}
                type="button"
                role="radio"
                aria-checked={ollamaWay === way}
                aria-label={t(`setup.ollama.${way}` as LocaleKey)}
                onClick={() => {
                  setOllamaWay(way);
                  if (way === "local") onTested(true);
                }}
                className={cn(
                  "rounded-xl border px-3 py-2.5 text-left text-[13px] transition-colors",
                  ollamaWay === way ? "border-accent bg-accent/10 text-ink" : "border-hairline/50 bg-card text-ink-secondary hover:bg-raised/40",
                )}
              >
                <span className="block font-semibold text-ink">{t(`setup.ollama.${way}` as LocaleKey)}</span>
                <span className="mt-0.5 block text-[11.5px]">{t(`setup.ollama.${way}Detail` as LocaleKey)}</span>
              </button>
            ))}
          </div>
          {ollamaWay === "cloud" && <KeyConnect plan="ollama" onTested={tested} />}
          {ollamaWay === "local" && <p className="mt-3 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.ollama.localNext")}</p>}
        </>
      ) : connection.method === "engine" ? (
        <EngineConnect plan={plan} chibitek={chibitek} domain={domain} onTested={tested} onSkip={onSkip} />
      ) : (
        <KeyConnect plan={plan} onTested={tested} />
      )}
      {!(plan === "ollama" && ollamaWay !== "cloud") && (ownerChoice.fixed ? (
        <p data-plan-owner="company" className="mt-3 text-[12.5px] leading-relaxed text-ink-secondary">{t("setup.owner.company")}</p>
      ) : (
        <div data-plan-owner={personal ? "personal" : "company"} className="mt-3 flex items-start justify-between gap-3 rounded-xl border border-hairline/40 bg-card/80 px-3.5 py-3 backdrop-blur-xl">
          <span className="min-w-0">
            <span className="block text-[13px] font-medium text-ink">{t("setup.owner.toggle")}</span>
            <span className="mt-0.5 block text-[12px] leading-relaxed text-ink-secondary">{t("setup.owner.toggleHint")}</span>
          </span>
          <Switch checked={personal} aria-label={t("setup.owner.toggle")} onClick={togglePersonal} />
        </div>
      ))}
      <WhatIsThis>
        <p>{t(`setup.plan.${plan}.what` as LocaleKey, { name })}</p>
      </WhatIsThis>
    </div>
  );
}
