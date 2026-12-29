// The setup wizard's decisions, kept pure so they are unit tested without
// React: which screens show for which picks, where to resume, what the
// Settings checklist says, and whether a person gets the full wizard or the
// gentle "Finish setting up Atomic" card. Progress lives in the workspace
// config (config.onboarding.setup), never in browser storage.

import type { Brand } from "./brand";
import type { OnboardingStatus } from "./onboarding";
import { firstName } from "../../shared/bot-interview";

// ── plans ─────────────────────────────────────────────────────────────

/** The cards on "Your AI plans". `apiKey` and `notSure` are not plans to
 * connect: one opens the API keys step, the other a recommendation. */
export type PlanId =
  | "claude"
  | "chatgpt"
  | "grok"
  | "cursor"
  | "museCode"
  | "gemini"
  | "ollama"
  | "kimi"
  | "qwen"
  | "opencodeGo"
  | "apiKey"
  | "notSure";

export type ConnectPlan = Exclude<PlanId, "apiKey" | "notSure">;

/** Card order on the screen, and the order connect screens follow. */
export const PLAN_IDS: readonly PlanId[] = ["claude", "chatgpt", "gemini", "grok", "cursor", "museCode", "ollama", "kimi", "qwen", "opencodeGo", "apiKey", "notSure"];
export const CONNECT_PLANS: readonly ConnectPlan[] = ["claude", "chatgpt", "gemini", "grok", "cursor", "museCode", "ollama", "kimi", "qwen", "opencodeGo"];

export function isPlanId(value: unknown): value is PlanId {
  return typeof value === "string" && (PLAN_IDS as readonly string[]).includes(value);
}

/** How a plan gets connected. Every method ends with a real test before the
 * green check: a fresh health probe of the engine, or a key test request.
 * - `engine`: install the engine's CLI in the app, then sign in in the app.
 * - `key`: paste the plan's key (saved through provider accounts), then test it.
 * - `engineAndKey`: install the CLI, then paste the key. */
export interface PlanConnection {
  method: "engine" | "key" | "engineAndKey";
  /** The engine's driver kind, for plans that run through a CLI. */
  driverKind?: string;
  /** shared/provider-accounts.ts id, for plans with a key. */
  provider?: string;
  /** How the engine signs in once installed. */
  signIn?: "claude" | "codex" | "meta" | "managed" | "cli";
}

export const PLAN_CONNECTIONS: Readonly<Record<ConnectPlan, PlanConnection>> = Object.freeze({
  claude: { method: "engine", driverKind: "claudeAgent", signIn: "claude" },
  chatgpt: { method: "engine", driverKind: "codex", signIn: "codex" },
  gemini: { method: "engine", driverKind: "antigravityAgent", signIn: "managed" },
  grok: { method: "engine", driverKind: "grokAgent", signIn: "cli" },
  cursor: { method: "engine", driverKind: "cursorAgent", signIn: "cli" },
  museCode: { method: "engine", driverKind: "museCode", signIn: "meta" },
  kimi: { method: "engine", driverKind: "kimiAgent", signIn: "cli" },
  ollama: { method: "key", provider: "ollamaCloud" },
  qwen: { method: "key", provider: "qwenCodingPlan" },
  opencodeGo: { method: "engineAndKey", driverKind: "opencodeGo", provider: "opencodeGo" },
});

/** The plans to connect, in screen order, from what the person picked. */
export function connectPlans(picks: readonly PlanId[]): ConnectPlan[] {
  return CONNECT_PLANS.filter((plan) => picks.includes(plan));
}

export type Recommendation =
  | { kind: "plan"; plan: ConnectPlan; localBackup: boolean }
  | { kind: "askErick" }
  | { kind: "startLocal" };

/** Chibitek staff's company plans, in the order they are shown and
 * recommended. Most staff have only Google Workspace with Gemini. */
export const CHIBITEK_PLAN_ORDER: readonly ConnectPlan[] = ["gemini", "claude", "chatgpt", "ollama"];

/** "Recommended setup" under the plan cards. With no plan picked (or only
 * "I'm not sure"): Chibitek staff ask Erick which company plan they have,
 * everyone else starts free with a local model. Otherwise the first picked
 * plan is the main AI, with free local AI suggested as a backup when the
 * person has only one plan. */
export function recommendation(picks: readonly PlanId[], chibitek: boolean | undefined): Recommendation {
  const plans = connectPlans(picks);
  if (!plans.length) return chibitek ? { kind: "askErick" } : { kind: "startLocal" };
  const order = chibitek ? [...CHIBITEK_PLAN_ORDER, ...CONNECT_PLANS.filter((plan) => !CHIBITEK_PLAN_ORDER.includes(plan))] : CONNECT_PLANS;
  const main = order.find((plan) => plans.includes(plan))!;
  // Gemini on a Workspace plan has a usage limit: free local AI always backs
  // it up, so the person never lands on pay-per-use.
  return { kind: "plan", plan: main, localBackup: plans.length === 1 || main === "gemini" };
}

// ── whose account a plan is (shared/personal-bot.ts) ──────────────────

/** How the connect screen settles a plan's owner. Chibitek staff connecting
 * a company plan (their Chibitek seat) get a Company account, fixed. Any
 * other plan is asked once with a toggle: Chibitek staff adding a plan of
 * their own start at Personal; everyone else starts at Company, so their
 * own bots keep working unless they say the account is theirs alone. */
export function planOwnerChoice(plan: ConnectPlan, chibitek: boolean | undefined): { fixed: boolean; personal: boolean } {
  if (chibitek && CHIBITEK_PLAN_ORDER.includes(plan)) return { fixed: true, personal: false };
  return { fixed: false, personal: Boolean(chibitek) };
}

// ── the company Google account (MDM GoogleDomain) ─────────────────────

/** True when `email` is an address at `domain` (or there is no domain to check). */
export function emailInDomain(email: string | null | undefined, domain: string | null | undefined): boolean {
  if (!domain) return true;
  const at = (email ?? "").trim().toLowerCase().split("@");
  return at.length === 2 && at[1] === domain.toLowerCase();
}

/** Pre-fill Google's account picker with the company domain (`hd`). Only
 * Google's own sign-in page is touched, and only a URL parameter: how the
 * sign-in finishes and where its tokens go do not change. */
export function withGoogleDomainHint(url: string, domain: string | null | undefined): string {
  if (!domain) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "accounts.google.com") return url;
    parsed.searchParams.set("hd", domain);
    return parsed.toString();
  } catch {
    return url;
  }
}

// ── screens ───────────────────────────────────────────────────────────

export type StepId =
  | "google"
  | "welcome"
  | "access"
  | "about"
  | "plans"
  | "connect"
  | "atomicEngine"
  | "localAi"
  | "apiKeys"
  | "accounts"
  | "computers"
  | "permissions"
  | "phone"
  | "chibi";

/** Steps in order. `connect` expands to one screen per picked plan. */
export const STEP_ORDER: readonly StepId[] = ["google", "welcome", "access", "about", "plans", "connect", "atomicEngine", "localAi", "apiKeys", "accounts", "computers", "permissions", "phone", "chibi"];

export interface Screen {
  step: StepId;
  plan?: ConnectPlan;
}

/** Stable id for a screen: `localAi`, `connect:claude`. */
export function screenKey(screen: Screen): string {
  return screen.plan ? `${screen.step}:${screen.plan}` : screen.step;
}

export function parseScreenKey(key: string): Screen | null {
  const [step, plan] = key.split(":");
  if (!(STEP_ORDER as readonly string[]).includes(step!)) return null;
  if (step === "connect") return (CONNECT_PLANS as readonly string[]).includes(plan ?? "") ? { step: "connect", plan: plan as ConnectPlan } : null;
  return plan === undefined ? { step: step as StepId } : null;
}

export interface ScreenOptions {
  picks: readonly PlanId[];
  /** The desktop app: permissions and iPhone pairing are about this Mac. */
  desktop: boolean;
  /** The desktop app's OS (window.ogb.platform), when known. Permissions
   * (macOS privacy switches) show only on macOS; the separate-computer step
   * (Podman's macOS installer and VM) is left out on Windows. */
  platform?: string;
  /** The organisation's MDM GoogleSignIn: the company Google sign-in comes
   * first (required: it cannot be skipped). */
  google?: GoogleSignInPolicy;
}

export type GoogleSignInPolicy = "required" | "suggested" | null;

/** Every screen for this person, in order. API keys only when "I have an
 * API key" was picked; permissions and the iPhone only on the desktop app. */
export function screensFor(options: ScreenOptions): Screen[] {
  const screens: Screen[] = [];
  for (const step of STEP_ORDER) {
    if (step === "google") {
      if (options.google) screens.push({ step });
      continue;
    }
    if (step === "connect") {
      // the company Google step already connects Gemini
      for (const plan of connectPlans(options.picks)) if (!(options.google && plan === "gemini")) screens.push({ step, plan });
      continue;
    }
    if (step === "apiKeys" && !options.picks.includes("apiKey")) continue;
    if ((step === "access" || step === "permissions" || step === "phone") && !options.desktop) continue;
    if (step === "permissions" && options.platform && options.platform !== "darwin") continue;
    if (step === "computers" && options.platform === "win32") continue;
    screens.push({ step });
  }
  return screens;
}

// ── progress ──────────────────────────────────────────────────────────

export type StepStatus = "done" | "skipped";

/** What config.onboarding.setup holds. Every field optional: an older
 * server, or a person who has not started, sends none of it. */
export interface SetupProgress {
  foundationRoles?: string[];
  picks?: PlanId[];
  /** Chibitek staff, known from the verified sign-in; never asked. */
  chibitek?: boolean;
  /** By screen key. Absent means not done yet. */
  steps?: Record<string, StepStatus>;
  /** The screen to reopen on after "Finish later". */
  lastScreen?: string;
  /** "Finish later" on a first run: from then on the gentle card, not the wizard. */
  deferredAt?: string;
  /** The gentle card's close button. */
  cardDismissedAt?: string;
}

export function readProgress(record: OnboardingStatus | undefined): SetupProgress {
  const setup = record?.setup;
  if (!setup || typeof setup !== "object") return {};
  return {
    ...setup,
    picks: (setup.picks ?? []).filter(isPlanId),
    steps: { ...setup.steps },
  };
}

/** Mark one screen, and remember where the person is. */
export function withStep(progress: SetupProgress, screen: Screen, status: StepStatus): SetupProgress {
  return { ...progress, steps: { ...progress.steps, [screenKey(screen)]: status } };
}

/** Where to open: an explicit screen (the checklist's Continue), else the
 * screen "Finish later" left on, else the first screen not done or skipped,
 * else the start. Always an index into `screens`. */
export function resumeIndex(screens: readonly Screen[], progress: SetupProgress, at?: string): number {
  const find = (key: string | undefined) => (key ? screens.findIndex((screen) => screenKey(screen) === key) : -1);
  const explicit = find(at);
  if (explicit >= 0) return explicit;
  const last = find(progress.lastScreen);
  if (last >= 0) return last;
  const open = screens.findIndex((screen) => !progress.steps?.[screenKey(screen)]);
  return open >= 0 ? open : 0;
}

export interface ChecklistItem {
  key: string;
  screen: Screen;
  status: StepStatus | "todo";
}

/** The Settings checklist: every screen this person would see except the
 * greeting, each done, skipped or not done yet. */
export function checklist(screens: readonly Screen[], progress: SetupProgress): ChecklistItem[] {
  return screens
    .filter((screen) => screen.step !== "welcome")
    .map((screen) => ({ key: screenKey(screen), screen, status: progress.steps?.[screenKey(screen)] ?? "todo" }));
}

/** True when every checklist item is done or skipped. */
export function setupFinished(screens: readonly Screen[], progress: SetupProgress): boolean {
  return checklist(screens, progress).every((item) => item.status !== "todo");
}

/** Fraction for the progress bar, 0 to 1, counting the screen being shown. */
export function progressFraction(index: number, total: number): number {
  if (total <= 1) return 1;
  return Math.min(1, Math.max(0, index / (total - 1)));
}

// ── wizard or card ────────────────────────────────────────────────────

export type WelcomeMode = "wizard" | "card" | "none";

/** Given that a first-run surface is due (onboarding.welcomeDue): a brand-new
 * install gets the full wizard; someone who finished an older welcome flow,
 * or chose "Finish later", gets the gentle card instead, until they close it. */
export function welcomeMode(due: boolean, record: OnboardingStatus | undefined): WelcomeMode {
  if (!due) return "none";
  const progress = readProgress(record);
  const existing = Boolean(record?.completedAt) || Boolean(progress.deferredAt);
  if (!existing) return "wizard";
  return progress.cardDismissedAt ? "none" : "card";
}

// ── who is setting up ─────────────────────────────────────────────────

/** What the welcome screens know about the person from their Chibitek
 * (Stiki) sign-in. Signed out, every field is undefined and the wizard asks. */
export interface WelcomeIdentity {
  firstName?: string;
  /** Their organization in Stiki, the "{company}" in "What do you do at {company}?". */
  company?: string;
  /** The deployment's company logo, only when the person's organization is
   * that company, so nobody is greeted with another company's logo. */
  companyLogo?: string;
  /** Whether that company is Chibitek itself. */
  chibitek?: boolean;
}

const companyKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, " ").replace(/\b(inc|llc|ltd|corp|co)\b/g, "").trim();

export function welcomeIdentity(signIn: { name?: string; orgName?: string | null } | null | undefined, brand: Pick<Brand, "companyName" | "companyLogo">): WelcomeIdentity {
  const company = signIn?.orgName?.trim() || undefined;
  const ours = Boolean(company && brand.companyName && companyKey(company) === companyKey(brand.companyName));
  return {
    firstName: firstName(signIn?.name),
    company,
    companyLogo: ours ? brand.companyLogo : undefined,
    chibitek: company ? companyKey(company) === "chibitek" : undefined,
  };
}
