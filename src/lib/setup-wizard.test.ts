import { describe, expect, it } from "vitest";
import { EMPTY_ONBOARDING, WELCOME_VERSION, welcomeDue } from "./onboarding";
import {
  checklist,
  emailInDomain,
  withGoogleDomainHint,
  connectPlans,
  parseScreenKey,
  PLAN_CONNECTIONS,
  progressFraction,
  readProgress,
  recommendation,
  resumeIndex,
  screenKey,
  screensFor,
  setupFinished,
  welcomeMode,
  withStep,
  type PlanId,
  type SetupProgress,
} from "./setup-wizard";

const keys = (picks: PlanId[], desktop = true) => screensFor({ picks, desktop }).map(screenKey);

describe("which screens show for which picks", () => {
  it("shows one connect screen per picked plan, in a fixed order", () => {
    expect(keys(["grok", "claude"])).toEqual([
      "welcome", "access", "about", "plans", "connect:claude", "connect:grok", "atomicEngine", "localAi", "accounts", "computers", "permissions", "phone", "chibi",
    ]);
  });

  it("adds the API keys step only for 'I have an API key'", () => {
    expect(keys(["claude"])).not.toContain("apiKeys");
    expect(keys(["apiKey"])).toEqual(["welcome", "access", "about", "plans", "atomicEngine", "localAi", "apiKeys", "accounts", "computers", "permissions", "phone", "chibi"]);
  });

  it("connects nothing for 'I'm not sure' or no picks", () => {
    expect(keys(["notSure"]).some((key) => key.startsWith("connect:"))).toBe(false);
    expect(keys([])).toEqual(keys(["notSure"]));
  });

  it("drops the Mac-only screens outside the desktop app", () => {
    expect(keys(["claude"], false)).not.toContain("permissions");
    expect(keys(["claude"], false)).not.toContain("phone");
  });

  it("always starts with the greeting and ends meeting Chibi", () => {
    for (const picks of [[], ["claude"], ["apiKey", "notSure"], ["ollama", "kimi", "qwen", "opencodeGo"]] as PlanId[][]) {
      const order = keys(picks);
      expect(order[0]).toBe("welcome");
      expect(order.at(-1)).toBe("chibi");
    }
  });

  it("knows how every plan connects", () => {
    expect(PLAN_CONNECTIONS.claude).toMatchObject({ method: "engine", signIn: "claude" });
    expect(PLAN_CONNECTIONS.chatgpt).toMatchObject({ method: "engine", signIn: "codex" });
    expect(PLAN_CONNECTIONS.grok).toMatchObject({ method: "engine", signIn: "cli" });
    expect(PLAN_CONNECTIONS.ollama).toMatchObject({ method: "key", provider: "ollamaCloud" });
    expect(PLAN_CONNECTIONS.qwen).toMatchObject({ method: "key", provider: "qwenCodingPlan" });
    expect(PLAN_CONNECTIONS.opencodeGo).toMatchObject({ method: "engineAndKey", driverKind: "opencodeGo", provider: "opencodeGo" });
    expect(connectPlans(["apiKey", "notSure", "qwen"])).toEqual(["qwen"]);
  });

  it("round-trips screen keys and refuses unknown ones", () => {
    for (const screen of screensFor({ picks: ["claude", "ollama", "apiKey"], desktop: true })) expect(parseScreenKey(screenKey(screen))).toEqual(screen);
    expect(parseScreenKey("connect:nope")).toBeNull();
    expect(parseScreenKey("connect")).toBeNull();
    expect(parseScreenKey("plans:claude")).toBeNull();
    expect(parseScreenKey("nonsense")).toBeNull();
  });
});

describe("the recommendation", () => {
  it("sends Chibitek staff who are not sure to Erick, and everyone else to free local AI", () => {
    expect(recommendation(["notSure"], true)).toEqual({ kind: "askErick" });
    expect(recommendation(["notSure"], false)).toEqual({ kind: "startLocal" });
    expect(recommendation([], undefined)).toEqual({ kind: "startLocal" });
    expect(recommendation(["apiKey"], true)).toEqual({ kind: "askErick" });
  });

  it("makes the first picked plan the main AI, with local AI as a backup for a single plan", () => {
    expect(recommendation(["grok"], true)).toEqual({ kind: "plan", plan: "grok", localBackup: true });
    expect(recommendation(["grok", "claude"], false)).toEqual({ kind: "plan", plan: "claude", localBackup: false });
  });
});

describe("resuming and the checklist", () => {
  const screens = screensFor({ picks: ["claude", "grok"], desktop: true });

  it("opens at the checklist's step, else where Finish later left off, else the first open step", () => {
    const progress: SetupProgress = { steps: { plans: "done", "connect:claude": "done" }, lastScreen: "localAi" };
    expect(screenKey(screens[resumeIndex(screens, progress, "accounts")]!)).toBe("accounts");
    expect(screenKey(screens[resumeIndex(screens, progress)]!)).toBe("localAi");
    expect(screenKey(screens[resumeIndex(screens, { steps: progress.steps })]!)).toBe("welcome");
    const pastGreeting = { steps: { welcome: "done" as const, access: "done" as const, about: "skipped" as const, ...progress.steps } };
    expect(screenKey(screens[resumeIndex(screens, pastGreeting)]!)).toBe("connect:grok");
    // a step the person can no longer see falls back too
    expect(resumeIndex(screens, { lastScreen: "connect:kimi" }, "connect:cursor")).toBe(0);
  });

  it("lists every step but the greeting as done, skipped or not done", () => {
    let progress: SetupProgress = {};
    progress = withStep(progress, { step: "plans" }, "done");
    progress = withStep(progress, { step: "connect", plan: "grok" }, "skipped");
    const items = checklist(screens, progress);
    // permissions come before the PAW interview
    expect(items[0]).toMatchObject({ key: "access", status: "todo" });
    expect(items[2]).toMatchObject({ key: "plans", status: "done" });
    expect(items.find((item) => item.key === "connect:grok")?.status).toBe("skipped");
    expect(items.find((item) => item.key === "localAi")?.status).toBe("todo");
    expect(items.some((item) => item.key === "welcome")).toBe(false);
    expect(setupFinished(screens, progress)).toBe(false);
    const all = screens.reduce((acc, screen) => withStep(acc, screen, "done"), {} as SetupProgress);
    expect(setupFinished(screens, all)).toBe(true);
  });

  it("reads progress defensively and drops unknown plan ids", () => {
    expect(readProgress(undefined)).toEqual({});
    expect(readProgress({ ...EMPTY_ONBOARDING, setup: { picks: ["claude", "bogus" as PlanId], steps: { plans: "done" } } })).toEqual({ picks: ["claude"], steps: { plans: "done" } });
  });

  it("fills the progress bar from the first screen to the last", () => {
    expect(progressFraction(0, 10)).toBe(0);
    expect(progressFraction(9, 10)).toBe(1);
    expect(progressFraction(3, 1)).toBe(1);
  });
});

describe("wizard or gentle card after the version bump", () => {
  const local = { remoteClient: false, legacyDone: false, hosted: false, canSave: true };
  const mode = (onboarding: typeof EMPTY_ONBOARDING) => welcomeMode(welcomeDue({ onboarding }, local), onboarding);

  it("is version 2", () => {
    expect(WELCOME_VERSION).toBe(2);
  });

  it("gives a brand-new install the full wizard", () => {
    expect(mode(EMPTY_ONBOARDING)).toBe("wizard");
  });

  it("offers someone who finished the old welcome flow the gentle card, until they close it", () => {
    const old = { ...EMPTY_ONBOARDING, completedAt: "2026-09-01T00:00:00.000Z", version: 1 };
    expect(mode(old)).toBe("card");
    expect(mode({ ...old, setup: { cardDismissedAt: "2026-10-01T00:00:00.000Z" } })).toBe("none");
  });

  it("shows the card, not the wizard again, after Finish later on a first run", () => {
    expect(mode({ ...EMPTY_ONBOARDING, setup: { deferredAt: "2026-10-01T00:00:00.000Z", lastScreen: "localAi" } })).toBe("card");
  });

  it("shows nothing once the new setup is finished", () => {
    expect(mode({ ...EMPTY_ONBOARDING, completedAt: "2026-10-01T00:00:00.000Z", version: 2 })).toBe("none");
  });

  it("shows nothing where no first-run surface is due", () => {
    expect(welcomeMode(false, EMPTY_ONBOARDING)).toBe("none");
  });
});

describe("the organisation's Google sign-in (MDM)", () => {
  const order = (google: "required" | "suggested" | null, picks: PlanId[] = ["gemini", "claude"]) => screensFor({ picks, desktop: true, google }).map(screenKey);

  it("opens on the company Google step when required or suggested, and not otherwise", () => {
    expect(order("required")[0]).toBe("google");
    expect(order("suggested")[0]).toBe("google");
    expect(order(null)).not.toContain("google");
  });

  it("does not ask to connect Gemini twice", () => {
    expect(order("required")).not.toContain("connect:gemini");
    expect(order("required")).toContain("connect:claude");
    expect(order(null)).toContain("connect:gemini");
  });

  it("checks the account's domain", () => {
    expect(emailInDomain("dana@example.invalid", "example.invalid")).toBe(true);
    expect(emailInDomain("Dana@example.invalid", "example.invalid")).toBe(true);
    expect(emailInDomain("dana@gmail.com", "example.invalid")).toBe(false);
    expect(emailInDomain("dana@evil-example.invalid", "example.invalid")).toBe(false);
    expect(emailInDomain(undefined, "example.invalid")).toBe(false);
    expect(emailInDomain("dana@gmail.com", null)).toBe(true);
  });

  it("pre-fills only Google's own sign-in page with the domain", () => {
    expect(withGoogleDomainHint("https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=s", "example.invalid")).toBe("https://accounts.google.com/o/oauth2/v2/auth?client_id=x&state=s&hd=example.invalid");
    expect(withGoogleDomainHint("https://login.microsoftonline.com/x", "example.invalid")).toBe("https://login.microsoftonline.com/x");
    expect(withGoogleDomainHint("https://accounts.google.com/x", null)).toBe("https://accounts.google.com/x");
    expect(withGoogleDomainHint("not a url", "example.invalid")).toBe("not a url");
  });
});

describe("the Google-only Chibitek employee", () => {
  it("is recommended Gemini first with free local AI as the backup", () => {
    expect(recommendation(["gemini"], true)).toEqual({ kind: "plan", plan: "gemini", localBackup: true });
    expect(recommendation(["claude", "gemini"], true)).toEqual({ kind: "plan", plan: "gemini", localBackup: true });
    expect(recommendation(["claude", "gemini"], false)).toEqual({ kind: "plan", plan: "claude", localBackup: false });
  });
});
