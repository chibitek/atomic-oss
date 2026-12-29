// The setup wizard's screens in each of their main states, rendered without
// a server: not installed, installing, failed, needs sign-in, testing, tested.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { checklist, screensFor, welcomeIdentity, withStep } from "@/lib/setup-wizard";
import type { InstanceInfo } from "@/state/store";
import { ChibiHello, chibiHelloDue } from "./ChibiHello";
import { FinishSetupCard } from "./FinishSetupCard";
import { ErrorBox, jobErrorText, SUPPORT_EMAIL, type SetupJobView } from "./parts";
import { requiredSignInPending } from "./managed";
import { ManagedSetupRows, SetupChecklistView } from "./SetupChecklist";
import { GoogleSignInView } from "./steps/GoogleStep";
import { connectedNames } from "./SetupWizard";
import { atomicEnginePhase, AtomicEngineView } from "./steps/AtomicEngineStep";
import { ComputersView } from "./steps/ComputersStep";
import { CliSignInView, EngineConnectView, enginePhase, KeyConnectView, planInstance } from "./steps/ConnectStep";
import { LocalAiView, type MachineView } from "./steps/LocalAiStep";
import { grantStatus, micStatus, PermissionsView } from "./steps/PermissionsStep";
import { TailscaleNote, TAILSCALE_IPHONE_URL, TAILSCALE_MAC_URL } from "./steps/PhoneStep";
import { CHIBITEK_PLANS, PlansStep } from "./steps/PlansStep";
import { AboutYouStep } from "./steps/AboutYouStep";
import { StikiSignInView } from "../StikiSignInSettings";
import { WelcomeStep } from "./steps/WelcomeStep";

const html = (element: ReactElement) => renderToStaticMarkup(element);
const noop = () => {};
const GB = 1024 ** 3;

const engine = (overrides: Partial<InstanceInfo> = {}, snapshot: InstanceInfo["snapshot"] = { state: "unavailable" }): InstanceInfo => ({
  instanceId: "grok",
  driverKind: "grokAgent",
  displayName: "Grok",
  install: { command: { darwin: "curl -fsSL https://x.ai/cli/install.sh | bash" }, docsUrl: "https://x.ai/cli" },
  models: { default: "m", options: [] },
  ...overrides,
  snapshot,
});
const job = (overrides: Partial<SetupJobView>): SetupJobView => ({ id: "j1", kind: "engine-install", state: "running", ...overrides });

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("window", {});
});
afterEach(() => vi.unstubAllGlobals());

describe("a connect screen's state", () => {
  it("follows the engine, the install job and the test", () => {
    expect(enginePhase({ loaded: false, instance: undefined, job: null, test: "idle" })).toBe("checking");
    expect(enginePhase({ loaded: true, instance: undefined, job: null, test: "idle" })).toBe("unavailable");
    // the engine list could not be fetched at all: an error with Try again, not "unavailable"
    expect(enginePhase({ loaded: true, instance: undefined, job: null, test: "idle", checkFailed: true })).toBe("checkFailed");
    expect(enginePhase({ loaded: true, instance: engine(), job: null, test: "idle" })).toBe("notInstalled");
    expect(enginePhase({ loaded: true, instance: engine(), job: job({}), test: "idle" })).toBe("installing");
    expect(enginePhase({ loaded: true, instance: engine(), job: job({ state: "failed", reason: "download" }), test: "idle" })).toBe("installFailed");
    expect(enginePhase({ loaded: true, instance: engine({}, { state: "available", authenticated: false }), job: null, test: "idle" })).toBe("needsSignIn");
    expect(enginePhase({ loaded: true, instance: engine({}, { state: "available", authenticated: true }), job: null, test: "idle" })).toBe("testing");
    expect(enginePhase({ loaded: true, instance: engine({}, { state: "available", authenticated: true }), job: null, test: "passed" })).toBe("tested");
    expect(enginePhase({ loaded: true, instance: engine({}, { state: "available" }), job: null, test: "failed" })).toBe("testFailed");
  });

  it("connects the workspace's own engine, never a Company one or an extra account", () => {
    const company = engine({ instanceId: "company.x.grok", managed: { organizationId: "o", organizationName: "O" } });
    const extra = engine({ instanceId: "grok-2", providerAccount: { provider: "grok", label: "Grok", kind: "signIn" } });
    const own = engine();
    expect(planInstance([company, extra, own], "grokAgent")).toBe(own);
    expect(planInstance([company, extra], "grokAgent")).toBe(extra);
    expect(planInstance([company], "grokAgent")).toBeUndefined();
  });
});

describe("the engine connect screen", () => {
  const view = (phase: Parameters<typeof EngineConnectView>[0]["phase"], extra: Partial<Parameters<typeof EngineConnectView>[0]> = {}) =>
    html(createElement(EngineConnectView, { name: "Grok", phase, onInstall: noop, onRetryTest: noop, ...extra }));

  it("offers a one-click install with no command shown", () => {
    const markup = view("notInstalled");
    expect(markup).toContain("Install Grok");
    expect(markup).toContain("You do not need to open Terminal");
    expect(markup).not.toContain("curl");
    expect(markup).not.toContain("<code");
  });

  it("shows progress while installing, with the technical output behind Show details", () => {
    const markup = view("installing", { job: job({ phase: "downloading", detail: "Downloading grok 1.2.3" }) });
    expect(markup).toContain("Downloading Grok");
    expect(markup).toContain('role="progressbar"');
    expect(markup).toContain("<details");
    expect(markup).toContain("Show details");
  });

  it("explains a failure in one sentence with Try again and Get help, and keeps Terminal as the last resort", () => {
    const markup = view("installFailed", { job: job({ state: "failed", reason: "download", detail: "curl: (6) Could not resolve host: x.ai" }), terminalCommand: "curl -fsSL https://x.ai/cli/install.sh | bash" });
    expect(markup).toContain(jobErrorText({ reason: "download" }));
    expect(markup).toContain("Try again");
    expect(markup).toContain(`Get help (${SUPPORT_EMAIL})`);
    expect(markup).toContain("Install it from Terminal instead");
    // the raw command and error only appear inside closed disclosures
    const before = markup.slice(0, markup.indexOf("<details"));
    expect(before).not.toContain("curl");
  });

  it("says PowerShell and Enter on Windows, never Terminal and Return", () => {
    expect(view("notInstalled", { windows: true })).toContain("You do not need to open PowerShell");
    const markup = view("installFailed", {
      windows: true,
      job: job({ state: "failed", reason: "no-installer" }),
      terminalCommand: "irm https://x.ai/cli/install.ps1 | iex",
    });
    expect(markup).toContain("Install it from PowerShell instead");
    expect(markup).toContain("paste it into PowerShell, press Enter");
    expect(markup).toContain("use the PowerShell option below");
    expect(markup).not.toMatch(/Terminal|Return/);
  });

  it("says an engine with no Windows CLI is not available on Windows yet instead of offering an install", () => {
    const markup = view("notInstalled", { windows: true, notOnWindows: true });
    expect(markup).toContain("Grok is not available on Windows yet");
    expect(markup).not.toContain("Install Grok");
  });

  it("says why an installed engine was not found, and lets the person check again", () => {
    const reason = "The Claude app is installed, but Claude Code (the part of Claude that Atomic runs) was not found.\nAtomic looked on its PATH and in:\n  /opt/homebrew/bin";
    const markup = view("notInstalled", { notFoundReason: reason, onRecheck: noop });
    expect(markup).toContain("I already have Grok. Check again");
    // the technical part waits behind Show details
    expect(markup.slice(markup.indexOf("<details"))).toContain("/opt/homebrew/bin");
    expect(markup.slice(0, markup.indexOf("<details"))).not.toContain("/opt/homebrew/bin");
  });

  it("says where it found the engine once it is installed", () => {
    expect(view("needsSignIn", { location: "/Users/k/.local/bin/claude" })).toContain("Found Grok at /Users/k/.local/bin/claude");
    expect(view("notInstalled", { location: "/Users/k/.local/bin/claude" })).not.toContain("Found Grok at");
  });

  it("asks to sign in once installed, then tests, then shows the green check only after the test", () => {
    expect(view("needsSignIn", { signIn: createElement("p", null, "SIGN-IN") })).toContain("SIGN-IN");
    expect(view("testing")).toContain("Making sure Grok works");
    expect(view("testing")).not.toContain("connected and working");
    expect(view("tested")).toContain("Grok is connected and working.");
    expect(view("testFailed")).toContain("did not answer the test");
  });
});

describe("in-app sign-in for Grok, Cursor and Kimi", () => {
  const view = (current: SetupJobView | null) => html(createElement(CliSignInView, { name: "Kimi", job: current, onStart: noop, onCancel: noop }));

  it("starts with a sign-in button", () => {
    expect(view(null)).toContain("Sign in to Kimi");
  });

  it("shows the vendor's page as a button and the code to type", () => {
    const markup = view(job({ kind: "engine-login", phase: "waiting", url: "https://www.kimi.com/device", code: "WDJB-MJHT" }));
    expect(markup).toContain("Open the sign-in page");
    expect(markup).toContain("WDJB-MJHT");
    expect(markup).toContain("Waiting for you to finish signing in");
    expect(markup).not.toContain("https://www.kimi.com/device");
  });

  it("offers to start again after it expires", () => {
    const markup = view(job({ kind: "engine-login", state: "failed", reason: "expired" }));
    expect(markup).toContain("Start sign-in again");
    expect(markup).toContain("took too long");
  });
});

describe("plan keys", () => {
  const view = (phase: Parameters<typeof KeyConnectView>[0]["phase"]) =>
    html(createElement(KeyConnectView, { name: "Ollama", phase, value: "", onChange: noop, onSave: noop, keyUrl: "https://ollama.com/settings/keys", signupUrl: "https://ollama.com/pricing" }));

  it("asks for the key with Get your key, and says when it was rejected", () => {
    const entering = view("entering");
    expect(entering).toContain('type="password"');
    expect(entering).toContain("Get your key");
    expect(entering).toContain("I don&#x27;t have a plan yet");
    expect(view("rejected")).toContain("did not accept this key");
    expect(view("unreachable")).toContain("Check that you are online");
  });

  it("shows the green check only once tested", () => {
    expect(view("entering")).not.toContain("connected and working");
    expect(view("tested")).toContain("Ollama is connected and working.");
  });
});

describe("plans", () => {
  it("lists every plan as a checkbox card and explains subscription versus pay-per-use", () => {
    const markup = html(createElement(PlansStep, { picks: ["claude"], chibitek: false, onToggle: noop }));
    expect(markup.match(/role="checkbox"/g)?.length).toBe(12);
    expect(markup).toContain("Meta Muse Code");
    expect(markup).toContain('aria-checked="true"');
    expect(markup).toContain("Pay-per-use");
    expect(markup).toContain("Use Claude as your main AI, with free AI on this Mac as a backup.");
  });

  it("shows Chibitek staff their company plans first, and who to ask", () => {
    const markup = html(createElement(PlansStep, { picks: [], chibitek: true, onToggle: noop }));
    expect(CHIBITEK_PLANS).toEqual(["gemini", "claude", "chatgpt", "ollama"]);
    const order = ["Gemini (your Chibitek Google account)", "Claude (Chibitek Team)", "ChatGPT (Chibitek Team)", "Other plans", "Grok"].map((text) => markup.indexOf(text));
    expect(order.every((position) => position >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(markup).toContain(`Ask Erick Grau (${SUPPORT_EMAIL})`);
    expect(SUPPORT_EMAIL).toBe("support@example.invalid");
  });

  it("recommends Gemini with free local AI as the backup for a Google-only Chibitek employee", () => {
    const markup = html(createElement(PlansStep, { picks: ["gemini"], chibitek: true, onToggle: noop }));
    expect(markup).toContain("Use Gemini with your Chibitek Google account. Free AI on this Mac takes over when Gemini hits its limit");
  });

  it("recommends free local AI to someone outside Chibitek who is not sure", () => {
    expect(html(createElement(PlansStep, { picks: ["notSure"], chibitek: false, onToggle: noop }))).toContain("Start free with AI that runs on this Mac");
  });
});

describe("welcome", () => {
  it("asks for a name and offers the chieOS sign-in, never who the person works for", () => {
    const signIn = createElement(StikiSignInView, { state: { status: "signedOut", provider: null, error: null, name: null, orgName: null } as never, busy: false, onSignIn: noop, onCancel: noop, onSignOut: noop });
    const markup = html(createElement(WelcomeStep, { name: "", onName: noop, signIn }));
    expect(markup).toContain("Subscribe to chieOS?");
    expect(markup).toContain("Nexus, Mochii and your other chieOS apps");
    expect(markup).not.toContain("Chibitek?");
    // no sign-in here (a browser, or a phone's view): only the name is asked
    expect(html(createElement(WelcomeStep, { name: "", onName: noop }))).not.toContain("Subscribe to chieOS?");
  });

  const chibitekBrand = { companyName: "Chibitek", companyLogo: "/chibitek-logo.png" };

  it("knows a signed-in person's first name, company and logo", () => {
    expect(welcomeIdentity({ name: "Ana Lopez", orgName: "Chibitek, Inc." }, chibitekBrand)).toEqual({
      firstName: "Ana", company: "Chibitek, Inc.", companyLogo: "/chibitek-logo.png", chibitek: true,
    });
    // another company: its name, never Chibitek's logo
    expect(welcomeIdentity({ name: "Sam Reed", orgName: "Northwind" }, chibitekBrand)).toEqual({
      firstName: "Sam", company: "Northwind", companyLogo: undefined, chibitek: false,
    });
    // a client deployment brands for the client
    expect(welcomeIdentity({ name: "Sam", orgName: "Northwind LLC" }, { companyName: "Northwind", companyLogo: "/nw.png" }).companyLogo).toBe("/nw.png");
    // signed out: the wizard asks everything
    expect(welcomeIdentity(null, chibitekBrand)).toEqual({ firstName: undefined, company: undefined, companyLogo: undefined, chibitek: undefined });
  });

  it("greets a signed-in person with their company", () => {
    const identity = welcomeIdentity({ name: "Ana Lopez", orgName: "Chibitek" }, chibitekBrand);
    const markup = html(createElement(WelcomeStep, { name: "Ana", identity, onName: noop }));
    expect(markup).toContain('src="/chibitek-logo.png"');
    expect(markup).toContain("Your Chibitek AI team is ready to meet you.");
    expect(markup).not.toContain("Do you work at Chibitek?");
  });

  it("asks what the person does at their company, and not for the company", () => {
    const markup = html(createElement(AboutYouStep, { answers: {}, chibitek: false, company: "Northwind", onChange: noop }));
    expect(markup).toContain("What do you do at Northwind?");
    expect(markup).not.toContain('id="paw-company"');
  });
});

describe("Atomic Engine", () => {
  it("is optional and explained when it is not installed, and green when it is", () => {
    const atomic = engine({ instanceId: "atomic-engine", driverKind: "customAcp" });
    expect(atomicEnginePhase(false, undefined)).toBe("checking");
    expect(atomicEnginePhase(true, atomic)).toBe("notInstalled");
    expect(atomicEnginePhase(true, { ...atomic, snapshot: { state: "available" } })).toBe("ready");
    const missing = html(createElement(AtomicEngineView, { phase: "notInstalled", chibitek: true, checking: false, onCheck: noop }));
    expect(missing).toContain("Optional");
    expect(missing).toContain("not available for this computer yet");
    expect(missing).not.toContain("atomic acp");
    expect(html(createElement(AtomicEngineView, { phase: "ready", chibitek: true, checking: false, onCheck: noop }))).toContain("installed and ready");
  });

  it("offers a one-click install wherever a package exists, on every OS, and shows progress and failures", () => {
    const atomic = engine({ instanceId: "atomic-engine", driverKind: "customAcp", install: { managed: { label: "Install Atomic Engine", downloadBytes: 101_000_000 } } });
    expect(atomicEnginePhase(true, atomic)).toBe("installable");
    expect(atomicEnginePhase(true, atomic, job({ kind: "engine-install", state: "running" }))).toBe("installing");
    expect(atomicEnginePhase(true, atomic, job({ kind: "engine-install", state: "failed", reason: "verify" }))).toBe("installFailed");
    const offer = html(createElement(AtomicEngineView, { phase: "installable", chibitek: true, checking: false, onCheck: noop, onInstall: noop, downloadBytes: 101_000_000 }));
    expect(offer).toContain("Install Atomic Engine");
    expect(offer).not.toMatch(/Terminal|PowerShell|atomic acp/);
    expect(html(createElement(AtomicEngineView, { phase: "installing", chibitek: true, checking: false, onCheck: noop }))).toContain("Installing Atomic Engine");
    expect(html(createElement(AtomicEngineView, { phase: "installFailed", chibitek: true, checking: false, onCheck: noop, onInstall: noop, job: job({ state: "failed", reason: "verify" }) }))).toContain("Try again");
  });
});

describe("free local AI", () => {
  const mac = (overrides: Partial<MachineView> = {}): MachineView => ({
    platform: "darwin",
    arch: "arm64",
    memoryBytes: 16 * GB,
    ollama: "running",
    localModel: { kind: "default", model: { tag: "gemma4:e4b", label: "Gemma 4", sizeGb: 6.6, note: "" } },
    ...overrides,
  });
  const view = (props: Partial<Parameters<typeof LocalAiView>[0]>) =>
    html(createElement(LocalAiView, { machine: mac(), installed: false, tools: null, ollamaJob: null, pull: null, onInstallOllama: noop, onStartOllama: noop, onCheck: noop, onDownload: noop, onCancelDownload: noop, ...props }));

  it("offers to install Ollama when it is missing, with its size", () => {
    const markup = view({ machine: mac({ ollama: "missing" }) });
    expect(markup).toContain("Install Ollama");
    expect(markup).toContain("About 200 MB");
  });

  it("opens a stopped Ollama with one button", () => {
    expect(view({ machine: mac({ ollama: "stopped" }) })).toContain("Open Ollama");
  });

  it("shows Ollama's download progress and a failure with Try again", () => {
    expect(view({ machine: mac({ ollama: "missing" }), ollamaJob: job({ kind: "ollama-install", phase: "downloading", received: 50 * 1024 ** 2, total: 200 * 1024 ** 2 }) })).toContain('aria-valuenow="25"');
    expect(view({ machine: mac({ ollama: "missing" }), ollamaJob: job({ kind: "ollama-install", state: "failed", reason: "verify" }) })).toContain("did not pass Atomic");
  });

  it("recommends Gemma 4 with its size before downloading, then a progress bar with Cancel", () => {
    const offer = view({});
    expect(offer).toContain("can comfortably run Gemma 4");
    expect(offer).toContain("Gemma 4, about 6.6 GB, free and private, runs on this computer.");
    expect(offer).toContain("Download Gemma 4 (6.6 GB)");
    const pulling = view({ pull: { received: 3.3 * GB, total: 6.6 * GB } });
    expect(pulling).toContain('aria-valuenow="50"');
    expect(pulling).toContain("Cancel");
  });

  it("notes chat-style work when the model reports no tools", () => {
    expect(view({ installed: true, tools: false })).toContain("best for chat-style work");
    expect(view({ installed: true, tools: true })).not.toContain("chat-style");
  });

  it("offers the small model as optional on 8 GB, and nothing on Intel", () => {
    expect(view({ machine: mac({ memoryBytes: 8 * GB, localModel: { kind: "optional", model: { tag: "gemma4:e2b-it-qat", label: "Gemma 4 (small)", sizeGb: 4.3, note: "" } } }) })).toContain("This is optional.");
    const intel = view({ machine: mac({ arch: "x64", localModel: { kind: "none", reason: "intel" } }) });
    expect(intel).toContain("runs slowly on Intel Macs");
    expect(intel).not.toContain("Download");
  });
});

describe("a computer for bots", () => {
  const view = (props: Partial<Parameters<typeof ComputersView>[0]>) =>
    html(createElement(ComputersView, { podman: null, wantsLocal: false, download: null, machine: null, onChooseLocal: noop, onLater: noop, onDownload: noop, onCheck: noop, onStart: noop, ...props }));
  const podman = { platform: "darwin", arch: "arm64", installed: false, running: false };

  it("defaults to a cloud computer later", () => {
    const markup = view({});
    expect(markup).toContain("Use a cloud computer later");
    expect(markup.indexOf("Use a cloud computer later")).toBeLessThan(markup.indexOf("Set one up on this Mac"));
  });

  it("downloads Podman, waits for the Installer, then starts the computer", () => {
    expect(view({ wantsLocal: true, podman })).toContain("Download Podman");
    expect(view({ wantsLocal: true, podman, download: job({ kind: "podman-download", phase: "verifying" }) })).toContain("Checking the download is genuine");
    expect(view({ wantsLocal: true, podman, download: job({ kind: "podman-download", state: "succeeded" }) })).toContain("I&#x27;ve installed it");
    expect(view({ wantsLocal: true, podman: { ...podman, installed: true } })).toContain("Create the computer");
    expect(view({ wantsLocal: true, podman: { ...podman, installed: true, running: true } })).toContain("ready for your bots");
  });

  it("offers the same guided installer on Intel Macs", () => {
    expect(view({ wantsLocal: true, podman: { ...podman, arch: "x64" } })).toContain("Download Podman");
  });
});

it("offers GUI retry for Podman download and start failures", () => {
  for (const kind of ["podman-download", "podman-machine"]) {
    const markup = html(createElement(ComputersView, { podman: { platform: "darwin", arch: "x64", installed: kind === "podman-machine", running: false }, wantsLocal: true,
      download: kind === "podman-download" ? job({ kind, state: "failed", reason: "download" }) : null,
      machine: kind === "podman-machine" ? job({ kind, state: "failed", reason: "install" }) : null,
      onChooseLocal: noop, onLater: noop, onDownload: noop, onCheck: noop, onStart: noop }));
    expect(markup).toContain("Try again");
    expect(markup).toContain('role="alert"');
    expect(markup).not.toMatch(/brew install|podman machine|Terminal/);
  }
});

describe("permissions", () => {
  const view = (props: Partial<Parameters<typeof PermissionsView>[0]>) =>
    html(createElement(PermissionsView, { mic: "not-determined", why: null, onWhy: noop, onAllowMic: noop, onOpenSettings: noop, screenOpened: false, ...props }));

  it("explains each permission in plain words, with Accessibility marked optional", () => {
    const markup = view({});
    expect(markup).toContain("Microphone");
    expect(markup).toContain("Screen Recording");
    expect(markup).toContain("Accessibility");
    expect(markup).toContain("Only needed if you let bots use this Mac");
  });

  it("explains why before macOS asks", () => {
    const why = view({ why: "mic" });
    expect(why).toContain("macOS shows a box asking");
    expect(why).not.toContain("Open System Settings</button>");
  });

  it("asks macOS for Screen Recording before sending anyone to System Settings, so Atomic is in the list", () => {
    const before = view({ why: "screen" });
    expect(before).toContain("Show the macOS question");
    expect(before).not.toContain("Screen Recording, then turn on the switch next to Atomic");
    const after = view({ screenAsked: true });
    expect(after).toContain("macOS now lists Atomic under Screen Recording");
    expect(after).toContain("Screen Recording, then turn on the switch next to Atomic");
    expect(after).toContain("Open System Settings");
  });

  it("offers Quit and reopen after System Settings, since macOS applies Screen Recording on restart", () => {
    expect(view({ screenAsked: true, screenOpened: true, onRestart: noop })).toContain("Quit and reopen Atomic");
    expect(view({ screenAsked: true, screenOpened: true })).not.toContain("Quit and reopen Atomic");
  });

  it("asks macOS for Accessibility first, then shows where to switch it on", () => {
    expect(view({ why: "accessibility" })).toContain("macOS asks if Atomic may control this computer");
    expect(view({ accessibilityAsked: true })).toContain("Accessibility, then turn on the switch next to Atomic");
  });

  it("shows each granted permission as on, with nothing left to do", () => {
    const markup = view({ mic: "granted", screen: "granted", accessibility: "granted" });
    expect(markup.match(/data-status="granted"/g)).toHaveLength(3);
    expect(markup).not.toContain("Turn on");
  });

  it("shows a picture of where to click and opens System Settings when it was denied", () => {
    const denied = view({ mic: "denied" });
    expect(denied).toContain('role="img"');
    expect(denied).toContain("Privacy &amp; Security, then Microphone");
    expect(denied).toContain("Open System Settings");
  });

  it("reads macOS's answer", () => {
    expect(micStatus("granted")).toBe("granted");
    expect(micStatus("restricted")).toBe("denied");
    expect(micStatus("unsupported")).toBe("unknown");
    expect(grantStatus("granted")).toBe("granted");
    expect(grantStatus("denied")).toBe("notGranted");
    expect(grantStatus("not-granted")).toBe("notGranted");
    expect(grantStatus(undefined)).toBe("unknown");
  });
});

describe("the iPhone", () => {
  it("says Tailscale is needed away from this Mac's Wi-Fi and links both App Store pages", () => {
    const markup = html(createElement(TailscaleNote));
    expect(markup).toContain("away from this Mac");
    expect(markup).toContain("Tailscale for iPhone");
    expect(markup).toContain("Tailscale for Mac");
    expect(TAILSCALE_IPHONE_URL).toMatch(/^https:\/\/apps\.apple\.com\//);
    expect(TAILSCALE_MAC_URL).toMatch(/^https:\/\/apps\.apple\.com\//);
  });
});

describe("errors", () => {
  it("always offer Get help by email, with details hidden", () => {
    const markup = html(createElement(ErrorBox, { message: "Something went wrong.", detail: "ECONNRESET" }));
    expect(markup).toContain(`Get help (${SUPPORT_EMAIL})`);
    expect(markup.indexOf("ECONNRESET")).toBeGreaterThan(markup.indexOf("<details"));
  });
});

describe("re-entry", () => {
  it("lists skipped and unfinished steps with Continue", () => {
    const screens = screensFor({ picks: ["claude"], desktop: true });
    const progress = withStep(withStep({}, { step: "plans" }, "done"), { step: "localAi" }, "skipped");
    const markup = html(createElement(SetupChecklistView, { items: checklist(screens, progress), onContinue: noop }));
    expect(markup).toContain("1 of 11 done");
    expect(markup).toContain("Skipped");
    expect(markup).toContain("Not done yet");
    expect(markup).toContain('aria-label="Continue setup: Free local AI"');
  });

  it("offers existing users a gentle card", () => {
    const markup = html(createElement(FinishSetupCard, { onContinue: noop, onDismiss: noop }));
    expect(markup).toContain("Finish setting up Atomic");
    expect(markup).toContain("Not now");
    expect(markup).not.toContain('role="dialog"');
  });

  it("names what is connected for You're all set", () => {
    const ready = engine({ displayName: "Claude" }, { state: "available", authenticated: true });
    const signedOut = engine({ displayName: "Grok" }, { state: "available", authenticated: false });
    expect(connectedNames([ready, signedOut])).toEqual(["Claude"]);
  });
});

describe("Chibi's hello", () => {
  it("appears once setup is done, only in Chibi's chat, with three first tasks", () => {
    const record = { completedAt: "2026-10-01T00:00:00.000Z", version: 2, reelSeen: false, hintsSeen: [] };
    expect(chibiHelloDue({ builtin: "chibi" }, record)).toBe(true);
    expect(chibiHelloDue({}, record)).toBe(false);
    expect(chibiHelloDue({ builtin: "chibi" }, { ...record, hintsSeen: ["chibi.hello"] })).toBe(false);
    expect(chibiHelloDue({ builtin: "chibi" }, { ...record, completedAt: "" })).toBe(false);
    const markup = html(createElement(ChibiHello, { name: "Dana", draftId: "bot:c:t", record, save: noop }));
    expect(markup).toContain("Hi Dana, I&#x27;m Chibi");
    expect(markup.match(/<li>/g)?.length).toBe(3);
  });
});

describe("the company Google account (MDM)", () => {
  const view = (props: Partial<Parameters<typeof GoogleSignInView>[0]>) =>
    html(createElement(GoogleSignInView, { stage: "start", required: false, domain: "example.invalid", onStart: noop, onRetryGemini: noop, onSkipGemini: noop, onUseOtherAccount: noop, ...props }));

  it("is one button, pre-labelled with the company domain", () => {
    const markup = view({});
    expect(markup).toContain("Sign in with Google");
    expect(markup).toContain("Use your @example.invalid account");
    expect(markup).not.toContain("Your company asks everyone");
  });

  it("says it is required when the organisation requires it", () => {
    expect(view({ required: true })).toContain("Your company asks everyone to do this first");
  });

  it("warns about an account outside the company domain and offers another", () => {
    const markup = view({ stage: "wrongDomain", accountEmail: "dana@gmail.com" });
    expect(markup).toContain("This isn&#x27;t your company account (dana@gmail.com). Sign out and use your @example.invalid account.");
    expect(markup).toContain("Use a different Google account");
    expect(markup).not.toContain("Signed in as");
  });

  it("says plainly when the Workspace has Gemini turned off, names Erick, and carries on with local AI", () => {
    const markup = view({ stage: "geminiOff" });
    expect(markup).toContain("doesn&#x27;t have Gemini for Atomic turned on yet. Ask Erick Grau (support@example.invalid).");
    expect(markup).toContain("Continue with free local AI");
    const done = view({ stage: "done", accountEmail: "dana@example.invalid", geminiWorks: false });
    expect(done).toContain("Signed in as dana@example.invalid.");
    expect(done).toContain("Your bots use free AI on this Mac until it is.");
    expect(view({ stage: "done", accountEmail: "dana@example.invalid", geminiWorks: true })).toContain("Gemini is connected and working.");
  });

  it("shows the organisation's keys as managed in Settings", () => {
    const markup = html(createElement(ManagedSetupRows, { managed: { googleSignIn: "required", googleDomain: "example.invalid" } }));
    expect(markup.match(/Managed by your organization/g)?.length).toBe(2);
    expect(markup).toContain("Required during setup");
    expect(markup).toContain("example.invalid");
    expect(html(createElement(ManagedSetupRows, { managed: { googleSignIn: null, googleDomain: null } }))).toBe("");
  });

  it("opens the wizard for a required sign-in not done yet, never for a suggested one", () => {
    expect(requiredSignInPending({ googleSignIn: "required", googleDomain: "example.invalid" }, {})).toBe(true);
    expect(requiredSignInPending({ googleSignIn: "required", googleDomain: "example.invalid" }, { google: "done" })).toBe(false);
    expect(requiredSignInPending({ googleSignIn: "suggested", googleDomain: null }, {})).toBe(false);
    expect(requiredSignInPending(null, {})).toBe(false);
  });

  it("names Gemini's backup and Apple Intelligence on the local AI screen", () => {
    const markup = html(createElement(LocalAiView, { machine: { platform: "darwin", arch: "arm64", memoryBytes: 16 * GB, ollama: "running", localModel: { kind: "default", model: { tag: "gemma4:e4b", label: "Gemma 4", sizeGb: 6.6, note: "" } } }, backupFor: "Gemini", appleIntelligence: true, installed: false, tools: null, ollamaJob: null, pull: null, onInstallOllama: noop, onStartOllama: noop, onCheck: noop, onDownload: noop, onCancelDownload: noop }));
    expect(markup).toContain("when Gemini hits its limit");
    expect(markup).toContain("Apple Intelligence is also on this Mac");
  });
});
