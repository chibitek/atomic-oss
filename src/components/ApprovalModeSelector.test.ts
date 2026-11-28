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
      { mode: "plan", label: "Plan", description: "Inspect and propose; approve the plan before actions can change anything" },
      {
        mode: "ask",
        label: "Ask for approval",
        description: "Requests approval for commands and file changes",
      },
      {
        mode: "edits",
        label: "Auto-accept edits",
        description: "Approves file edits automatically; other actions can still require approval",
      },
      {
        mode: "auto",
        label: "Approve for me",
        description: "Uses the provider's automatic review to approve routine actions and ask about others",
      },
      {
        mode: "full",
        label: "GOD MODE",
        description: "Full computer access (elevated risk)",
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
      "plan",
      "ask",
      "auto",
      "full",
      "custom",
    ]);
    expect(approvalModeOptionsFor("claudeAgent").map((option) => option.mode)).toEqual([
      "plan",
      "ask",
      "edits",
      "auto",
      "full",
    ]);
  });

  it.each(["cursorAgent", "opencodeGo"])("offers Full access for %s, and no Edits level it cannot map", (kind) => {
    expect(approvalModeOptionsFor(kind).map((option) => option.mode)).toEqual(["ask", "auto", "full"]);
    expect(approvalModeOptionsFor(kind, false).map((option) => option.mode)).toEqual(["ask", "auto"]);
  });

  it("offers Grok its native acceptEdits as Auto-accept edits", () => {
    expect(approvalModeOptionsFor("grokAgent").map((option) => option.mode)).toEqual(["ask", "edits", "auto", "full"]);
    expect(approvalModeOptionsFor("grokAgent", false).map((option) => option.mode)).toEqual(["ask", "edits", "auto"]);
  });

  it("offers Antigravity Auto as the explicit full-access grant, not native review", () => {
    const options = approvalModeOptionsFor("antigravityAgent");
    expect(options.map(({ mode, label }) => ({ mode, label }))).toEqual([
      { mode: "ask", label: "Ask for approval" },
      { mode: "edits", label: "Auto-accept edits" },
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
      expect(html).toContain('aria-label="Ask for approval for Antigravity"');
      expect(html).not.toContain('aria-label="Auto (full access)');
    }
    expect(render("full")).toContain('aria-label="Auto (full access) for Antigravity"');
    expect(render("full", false, false)).toContain('aria-label="Auto (full access) for Antigravity"');
  });

  it("explains Auto fallbacks and does not elevate unknown providers", () => {
    expect(approvalModeOptionsFor("grokAgent").find((option) => option.mode === "auto")?.description).toContain("automatic review to approve routine actions");
    expect(approvalModeOptionsFor("customAgent").find((option) => option.mode === "auto")?.description).toContain("behaves like Ask");
    expect(approvalModeOptionsFor("customAgent").map((option) => option.mode)).toEqual(["ask", "auto"]);
  });

  it("hides trusted modes when the packaged desktop bridge is unavailable", () => {
    expect(approvalModeOptionsFor("codex", false).map((option) => option.mode)).toEqual([
      "plan",
      "ask",
      "auto",
    ]);
  });

  it("keeps the composer trigger icon-only and the settings trigger labeled", () => {
    const compact = renderToStaticMarkup(createElement(ApprovalModeSelector, {
      approvalMode: "full", providerName: "Grok", driverKind: "grokAgent", onSelect: () => {},
    }));
    expect(compact).toContain('aria-label="GOD MODE for Grok"');
    expect(compact).toContain('title="GOD MODE"');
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
    expect(html).toContain('<span class="whitespace-nowrap">Ask</span>');
    expect(html).toContain('aria-label="Ask for approval for Codex"');
  });

  it("shows GOD MODE on the trigger while the workspace switch is on", () => {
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
    }))).toContain('aria-label="Ask for approval for Engine"');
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
