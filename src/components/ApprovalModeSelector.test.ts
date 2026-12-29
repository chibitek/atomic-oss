import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FullAccessWarning } from "./FullAccessWarning";

import {
  ApprovalModeSelector,
  approvalModeOptions,
  approvalModeOptionsFor,
  approvalModeSelectionRequiresLocalDesktop,
} from "./ApprovalModeSelector";

describe("approval mode selector", () => {
  it("discloses delegated work in the GOD MODE confirmation", () => {
    const html = renderToStaticMarkup(createElement(FullAccessWarning, {
      open: true, onCancel: () => {}, onConfirm: () => {},
    }));
    expect(html).toContain("tasks delegated by your Chief or other bots");
    expect(html).toContain("does not enable GOD MODE on other bots");
    expect(html).not.toContain("Requests that come from another bot still get the usual checks");
  });
  it("lists the approval levels with their plain-language copy", () => {
    expect(approvalModeOptions().map(({ mode, label, description }) => ({ mode, label, description }))).toEqual([
      { mode: "auto", label: "Auto", description: "Runs what it judges lower-risk, blocks the rest, rarely asks" },
      { mode: "ask", label: "Manual", description: "Asks before edits and most commands" },
      { mode: "edits", label: "Accept edits", description: "Edits and deletes project files without asking" },
      { mode: "plan", label: "Plan", description: "Explores and presents a plan before editing" },
      {
        mode: "full",
        label: "GOD MODE",
        description: "Bypasses permission prompts. Runs edits and commands without stopping for your OK. Questions and requests for a secret still wait for you.",
      },
      {
        mode: "custom",
        label: "Custom (config.toml)",
        description: "Uses permissions defined in config.toml",
      },
    ]);
  });

  it("offers provider-supported Full access but keeps config.toml Codex-only", () => {
    expect(approvalModeOptionsFor("codex").map((option) => option.mode)).toEqual([
      "auto",
      "ask",
      "plan",
      "full",
      "custom",
    ]);
    expect(approvalModeOptionsFor("claudeAgent").map((option) => option.mode)).toEqual([
      "auto",
      "ask",
      "edits",
      "plan",
      "full",
    ]);
  });

  it.each(["cursorAgent", "opencodeGo"])("offers Full access for %s, and no Edits level it cannot map", (kind) => {
    expect(approvalModeOptionsFor(kind).map((option) => option.mode)).toEqual(["auto", "ask", "full"]);
    expect(approvalModeOptionsFor(kind, false).map((option) => option.mode)).toEqual(["auto", "ask"]);
  });

  it("offers Grok its native acceptEdits as Accept edits", () => {
    expect(approvalModeOptionsFor("grokAgent").map((option) => option.mode)).toEqual(["auto", "ask", "edits", "full"]);
    expect(approvalModeOptionsFor("grokAgent", false).map((option) => option.mode)).toEqual(["auto", "ask", "edits"]);
  });

  it("offers Antigravity Auto as the explicit full-access grant, not native review", () => {
    const options = approvalModeOptionsFor("antigravityAgent");
    expect(options.map(({ mode, label }) => ({ mode, label }))).toEqual([
      { mode: "ask", label: "Manual" },
      { mode: "edits", label: "Accept edits" },
      { mode: "full", label: "Auto (full access)" },
    ]);
    expect(options[2].chip).toBe("Auto");
    expect(options[2].description).toContain("Automatically approve tool requests");
    expect(approvalModeOptionsFor("antigravityAgent", false).map((option) => option.mode)).toEqual(["ask", "edits"]);
  });

  it("shows the effective Antigravity mode without upgrading saved Auto settings", () => {
    const render = (mode: "ask" | "auto" | "full" | undefined, autoApprove = false, trustedModesAvailable = true) => renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: mode, autoApprove, trustedModesAvailable,
      providerName: "Antigravity", driverKind: "antigravityAgent", onSelect: () => {},
    }));
    for (const html of [render("ask"), render("auto"), render(undefined, true)]) {
      expect(html).toContain('aria-label="Manual for Antigravity"');
      expect(html).not.toContain('aria-label="Auto (full access)');
    }
    expect(render("full")).toContain('aria-label="Auto (full access) for Antigravity"');
    expect(render("full", false, false)).toContain('aria-label="Auto (full access) for Antigravity"');
  });

  it("explains Auto fallbacks and does not elevate unknown providers", () => {
    expect(approvalModeOptionsFor("grokAgent").find((option) => option.mode === "auto")?.description).toContain("Runs what it judges lower-risk");
    expect(approvalModeOptionsFor("customAgent").find((option) => option.mode === "auto")?.description).toContain("behaves like Ask");
    expect(approvalModeOptionsFor("customAgent").map((option) => option.mode)).toEqual(["auto", "ask"]);
  });

  it("hides trusted modes when the packaged desktop bridge is unavailable", () => {
    expect(approvalModeOptionsFor("codex", false).map((option) => option.mode)).toEqual([
      "auto",
      "ask",
      "plan",
    ]);
  });

  it("keeps the composer trigger icon-only and the settings trigger labeled", () => {
    const compact = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "full", providerName: "Grok", driverKind: "grokAgent", onSelect: () => {},
    }));
    expect(compact).toContain('aria-label="GOD MODE for Grok"');
    expect(compact).toContain('title="Full access active"');
    expect(compact).not.toMatch(/<span class="truncate">GOD MODE<\/span>/);
    const settings = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "full", providerName: "Grok", driverKind: "grokAgent", onSelect: () => {}, wide: true,
    }));
    expect(settings).toMatch(/<span class="truncate">GOD MODE<\/span>/);
  });

  it("keeps the active mode visible when the composer requests a label", () => {
    const html = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "ask", providerName: "Codex", driverKind: "codex", onSelect: () => {}, showLabel: true,
    }));
    expect(html).toContain('<span class="whitespace-nowrap">Manual</span>');
    expect(html).toContain('aria-label="Manual for Codex"');
  });

  it("names GOD MODE on the trigger while the workspace switch is on", () => {
    const render = (driverKind: string) => renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "ask", providerName: "Engine", driverKind, onSelect: () => {}, godMode: true,
    }));
    expect(render("grokAgent")).toContain('aria-label="GOD MODE for Engine"');
    expect(render("kimiAgent")).toContain('aria-label="GOD MODE for Engine"');
    // An engine without a Full of its own is covered too: the harness answers
    // its tool permissions, so the trigger still tells the truth.
    expect(render("customAcp")).toContain('aria-label="GOD MODE for Engine"');
    expect(render("piAgent")).toContain('aria-label="GOD MODE for Engine"');
    // With the switch off, the bot's own level shows again.
    expect(renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "ask", providerName: "Engine", driverKind: "customAcp", onSelect: () => {}, godMode: false,
    }))).toContain('aria-label="Manual for Engine"');
  });

  it("warns about the whole workspace before GOD MODE turns on", () => {
    const html = renderToStaticMarkup(createElement(FullAccessWarning, {
      open: true, scope: "workspace", onCancel: () => {}, onConfirm: () => {},
    }));
    expect(html).toContain("Turn on GOD MODE for the whole workspace?");
    expect(html).toContain("Questions and secret requests still wait for you.");
    expect(html).toContain("Turn it off any time");
    expect(html).not.toContain("—");
  });

  it("locks an existing Custom bot to the local packaged desktop", () => {
    expect(approvalModeSelectionRequiresLocalDesktop("custom", false)).toBe(true);
    expect(approvalModeSelectionRequiresLocalDesktop("ask", false)).toBe(false);
    expect(approvalModeSelectionRequiresLocalDesktop("custom", true)).toBe(false);
    const html = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "custom", trustedModesAvailable: false,
      providerName: "Missing provider", driverKind: "", onSelect: () => {},
    }));
    expect(html).toContain('aria-label="Custom (config.toml) for Missing provider"');
  });
});

describe("the composer's level picker carries no GOD MODE text", () => {
  const render = (props: Record<string, unknown>) => renderToStaticMarkup(createElement(ApprovalModeSelector, {
    providerName: "Engine", driverKind: "claudeAgent", onSelect: () => {}, quietFullAccess: true, ...props,
  } as never));
  it("is a plain icon whether or not full access is on", () => {
    for (const props of [{ approvalMode: "full" }, { approvalMode: "ask", godMode: true }, { approvalMode: "ask", godMode: false }]) {
      const html = render(props);
      // Nothing a person reads on the closed trigger; the level is still in
      // its accessible name, and the open menu has a GOD MODE row.
      expect(html.replace(/<[^>]+>/g, "")).not.toContain("GOD MODE");
      expect(html).not.toContain("session-god-mode-state");
      // The amber badge beside it is the one lit mark, so the icon is not tinted.
      expect(html).not.toContain("bg-accent/15");
    }
  });
  it("still names the level for a screen reader and in the tooltip", () => {
    expect(render({ approvalMode: "ask" })).toContain('aria-label="Manual for Engine"');
    expect(render({ approvalMode: "full" })).toContain('title="Full access active"');
  });
  it("keeps the accent on the settings selector, which has no badge", () => {
    const html = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "full", providerName: "Engine", driverKind: "claudeAgent", onSelect: () => {}, wide: true,
    }));
    expect(html).toContain("bg-accent/15");
  });
});

describe("composer parity and GOD MODE pill removal", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  it("never falls back to the workspace GOD MODE switch for the composer's mode control", () => {
    const composer = read("./Composer.tsx");
    const controls = read("./ComposerSessionControls.tsx");
    expect(composer).not.toContain("godModeEnabled");
    expect(composer).not.toContain("sessionGodModeState");
    // Full access for the picker and the badge is the server's effective level
    // for the thread; the workspace switch only gates timed goal runs.
    expect(controls).toContain('return bot.workMode ? bot.workMode === "full" : approvalModeFor(bot) === "full";');
    expect(controls).toContain("godMode={fullAccess && Boolean(bot.workModeWorkspaceOverride)}");
    expect(controls).toContain("timedAvailable={!sendGoal && godModeEnabled(state.config)}");
    // Only so the picker can offer the way back to it, never as the mode in force.
    expect(controls).toContain("workspaceOn={godModeEnabled(state.config)}");
    expect(controls.match(/godModeEnabled\(/g)).toHaveLength(2);
  });
  it("removes the iOS GOD MODE pill above the composer", () => {
    const chat = read("../../ios/App/ChatView.swift");
    expect(chat).not.toContain('RunModeIndicator(mode: "GOD MODE", goal:');
    expect(chat).not.toContain("phone-run-mode-indicator");
  });
  it("gives iOS a two-row session box with Goal mode and keeps Android composer order", () => {
    const chat = read("../../ios/App/ChatView.swift");
    const iosStart = chat.indexOf("Two-row session box for connected bot chats");
    expect(iosStart).toBeGreaterThan(0);
    const iosToolbar = ["composerInputField", "composerAttachButton", "GoalControl(", "composer-computer", "SessionFullAccessBadge(", "composerTrailingActions"]
      .map((id) => chat.indexOf(id, iosStart));
    expect(iosToolbar.every((at) => at > 0)).toBe(true);
    expect([...iosToolbar].sort((a, b) => a - b)).toEqual(iosToolbar);
    expect(chat).not.toContain("composer-approval-mode");
    expect(chat).not.toContain('Image(systemName: "command")');
    const android = read("../../android/app/src/main/kotlin/com/openmausbot/companion/ui/ChatScreen.kt");
    const start = android.indexOf("Same controls, same order as the macOS composer");
    const order = ["ic_attach_file", "SessionGodMode.label(on)", "ic_display", "BasicTextField(", 'contentDescription = "Stop"', "ic_mic", 'contentDescription = "Send"']
      .map((id) => android.indexOf(id, start));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });
});
