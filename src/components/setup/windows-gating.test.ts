// What the Windows desktop app leaves out or replaces: the macOS-only setup
// steps and the Ollama installer. Rendered without a server, like
// setup-steps.test.ts. RTK's Windows status is tested in server/rtk.test.ts,
// the Windows policy keys in electron/managed-prefs.test.mjs.
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/lib/i18n";
import { checklist, screenKey, screensFor, type PlanId } from "@/lib/setup-wizard";
import { recommendLocalModel } from "../../../shared/local-models";
import { LocalAiView, type MachineView } from "./steps/LocalAiStep";

const html = (element: ReactElement) => renderToStaticMarkup(element);
const noop = () => {};
const GB = 1024 ** 3;

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("window", {});
});
afterEach(() => vi.unstubAllGlobals());

const keys = (platform: string | undefined, picks: PlanId[] = ["claude"]) => screensFor({ picks, desktop: true, platform }).map(screenKey);

describe("setup wizard screens per platform", () => {
  it("keeps every step on macOS, exactly as before", () => {
    expect(keys("darwin")).toEqual(keys(undefined));
    expect(keys("darwin")).toEqual(expect.arrayContaining(["localAi", "computers", "permissions", "phone"]));
  });

  it("leaves out the Podman computer and the macOS permissions on Windows, keeping local AI and the phone", () => {
    const windows = keys("win32");
    expect(windows).not.toContain("computers");
    expect(windows).not.toContain("permissions");
    // Atomic Engine installs on every OS
    expect(windows).toContain("atomicEngine");
    expect(windows).toEqual(expect.arrayContaining(["welcome", "plans", "connect:claude", "localAi", "accounts", "phone", "chibi"]));
  });

  it("never lists a hidden step as left to do in Settings > Setup", () => {
    const items = checklist(screensFor({ picks: ["claude"], desktop: true, platform: "win32" }), { steps: {} });
    expect(items.map((item) => item.key)).not.toContain("permissions");
    expect(items.map((item) => item.key)).not.toContain("computers");
  });
});

describe("free local AI on Windows", () => {
  const windows = (overrides: Partial<MachineView> = {}): MachineView => ({
    platform: "win32",
    arch: "x64",
    memoryBytes: 32 * GB,
    ollama: "missing",
    localModel: recommendLocalModel({ platform: "win32", arch: "x64", memoryBytes: 32 * GB }),
    ...overrides,
  });
  const view = (machine: MachineView, onInstallOllama = noop) =>
    html(createElement(LocalAiView, { machine, installed: false, tools: null, ollamaJob: null, pull: null, onInstallOllama, onStartOllama: noop, onCheck: noop, onDownload: noop, onCancelDownload: noop }));

  it("offers Atomic's own Ollama install, with the recommended model, and no Mac wording", () => {
    const markup = view(windows());
    expect(markup).toContain("Install Ollama</button>");
    expect(markup).toContain("Gemma 4");
    expect(markup).not.toContain("Mac");
    expect(markup).not.toContain("Applications folder");
  });

  it("opens a stopped Ollama, and confirms a running one", () => {
    expect(view(windows({ ollama: "stopped" }))).toContain("Open Ollama");
    expect(view(windows({ ollama: "running" }))).toContain("Ollama is installed and running.");
  });

  it("never mentions Apple Intelligence on Windows", () => {
    const markup = html(createElement(LocalAiView, { machine: windows({ ollama: "running" }), appleIntelligence: true, installed: false, tools: null, ollamaJob: null, pull: null, onInstallOllama: noop, onStartOllama: noop, onCheck: noop, onDownload: noop, onCancelDownload: noop }));
    expect(markup).not.toContain("Apple Intelligence");
  });
});
