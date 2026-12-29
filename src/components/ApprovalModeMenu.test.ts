// The level picker's menu: GOD MODE is always its first row. It is checked
// while GOD MODE is in force, selectable where this client may grant it, and
// otherwise listed with the reason it cannot be chosen here. Vitest runs in
// node, so a click is the row's own onClick, found in the element tree; the
// real clicks are driven in scripts/testing/composer-picker-measure.ts.
import { readFileSync } from "node:fs";
import { createElement, isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { setLocale, t } from "@/lib/i18n";
import { locales } from "@/locales";
import type { ApprovalMode } from "../../shared/approval-mode";
import { persistBotUpdate, persistTaskApproval } from "@/state/store";
import { approvalMenuModel, type ApprovalMenuInput } from "./approval-mode-menu";
import { ApprovalModeMenu } from "./ApprovalModeMenu";
import { ApprovalModeSelector } from "./ApprovalModeSelector";

afterEach(() => { setLocale("en"); });

const model = (input: Partial<ApprovalMenuInput> = {}) => approvalMenuModel({
  driverKind: "claudeAgent", providerName: "Claude", mode: "ask", workspaceGodMode: false, trustedModesAvailable: true, ...input,
});
const checked = (input: Partial<ApprovalMenuInput>) => model(input).rows.filter((row) => row.checked).map((row) => row.mode);
const fallback = (input: Partial<ApprovalMenuInput>) => model(input).rows.filter((row) => row.fallback).map((row) => row.mode);
const godModeRow = (input: Partial<ApprovalMenuInput>) => model(input).rows[0]!;

type Props = Record<string, unknown> & { children?: ReactNode };
/** Every host element the menu renders, with function components called. */
function elements(node: ReactNode): Array<ReactElement<Props>> {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<Props>(node)) return [];
  if (typeof node.type === "function") return elements((node.type as (props: Props) => ReactNode)(node.props));
  return [node, ...elements(node.props.children)];
}
function menu(input: Partial<ApprovalMenuInput> = {}, extra: { onOpenGoal?: () => void } = {}) {
  const onSelect = vi.fn<(mode: ApprovalMode) => void>();
  const onClose = vi.fn();
  const element = createElement(ApprovalModeMenu, {
    model: model(input), providerName: input.providerName ?? "Claude", planUnavailable: false, onSelect, onClose, ...extra,
  });
  const all = elements(element);
  const rows = all.filter((item) => item.props.role === "menuitemradio");
  const click = (item: ReactElement<Props> | undefined) => (item!.props.onClick as () => void)();
  return {
    onSelect, onClose, all, rows, click,
    row: (mode: ApprovalMode) => rows.find((item) => item.props["data-mode"] === mode),
    html: renderToStaticMarkup(element),
  };
}
const text = (html: string) => html.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ").replace(/&gt;/g, ">").replace(/&#x27;/g, "'")
  .replace(/\s+/g, " ").trim();

describe("which row is checked", () => {
  it("is the saved level while GOD MODE is off", () => {
    expect(checked({ mode: "ask" })).toEqual(["ask"]);
    expect(checked({ mode: "auto" })).toEqual(["auto"]);
    expect(checked({ mode: "plan" })).toEqual(["plan"]);
    expect(model({ mode: "ask" }).godMode).toBeNull();
  });

  it("is GOD MODE, and only GOD MODE, while the workspace switch covers the bot", () => {
    for (const mode of ["ask", "auto", "edits"] as const) {
      expect(checked({ mode, workspaceGodMode: true })).toEqual(["full"]);
    }
    expect(model({ workspaceGodMode: true }).godMode).toBe("workspace");
    // The screenshot that started this: Atomic Engine has no Full of its own,
    // the workspace switch was on, and the list showed Manual as checked.
    expect(checked({ driverKind: "atomicEngine", providerName: "Atomic Engine", mode: "ask", workspaceGodMode: true })).toEqual(["full"]);
  });

  it("is GOD MODE when it is the bot's own level", () => {
    expect(checked({ mode: "full" })).toEqual(["full"]);
    expect(model({ mode: "full" }).godMode).toBe("own");
    expect(fallback({ mode: "full" })).toEqual([]);
  });

  it("lists GOD MODE first on every engine and in every state", () => {
    for (const driverKind of ["claudeAgent", "codex", "grokAgent", "cursorAgent", "atomicEngine", "piAgent", "antigravityAgent", ""]) {
      for (const trustedModesAvailable of [true, false]) {
        for (const workspaceGodMode of [true, false]) {
          const rows = model({ driverKind, trustedModesAvailable, workspaceGodMode }).rows;
          expect(rows[0]!.mode, `${driverKind} ${trustedModesAvailable} ${workspaceGodMode}`).toBe("full");
          expect(rows.filter((row) => row.mode === "full")).toHaveLength(1);
          expect(rows.filter((row) => row.checked)).toHaveLength(1);
        }
      }
    }
  });

  it("names the row GOD MODE, in every language", () => {
    for (const code of Object.keys(locales)) {
      setLocale(code);
      expect(godModeRow({}).label, code).toBe("GOD MODE");
      expect(godModeRow({ workspaceGodMode: true, driverKind: "antigravityAgent" }).label, code).toBe("GOD MODE");
    }
  });
});

describe("the saved level under workspace GOD MODE", () => {
  it("is marked as the fallback and carries no checkmark", () => {
    expect(fallback({ mode: "ask", workspaceGodMode: true })).toEqual(["ask"]);
    expect(fallback({ mode: "auto", workspaceGodMode: true })).toEqual(["auto"]);
    expect(fallback({ mode: "ask" })).toEqual([]);
    const { html, rows } = menu({ mode: "ask", workspaceGodMode: true });
    expect(html.match(/aria-checked="true"/g)).toHaveLength(1);
    expect(html.match(/Used when GOD MODE is off/g)).toHaveLength(1);
    const manual = renderToStaticMarkup(rows.find((item) => item.props["data-mode"] === "ask")!);
    expect(manual).toContain('aria-checked="false"');
    expect(text(manual)).toBe("Manual Used when GOD MODE is off Asks before edits and most commands");
    // One checkmark in the whole menu, on the GOD MODE row.
    expect(html.match(/lucide-check(?![-\w])/g)).toHaveLength(1);
    expect(renderToStaticMarkup(rows[0]!)).toMatch(/lucide-check(?![-\w])/);
  });

  it("can be chosen, which takes this conversation out of GOD MODE", () => {
    const { row, click, onSelect } = menu({ mode: "ask", workspaceGodMode: true });
    click(row("auto"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("auto");
  });

  it("can go back to GOD MODE on any engine while the workspace switch is on", () => {
    // Atomic Engine has no Full of its own: the workspace switch covers it.
    const engine = { mode: "ask" as const, driverKind: "atomicEngine", providerName: "Atomic Engine" };
    expect(model({ ...engine, workspaceOn: true }).rows[0]).toMatchObject({ checked: false, selectable: true, reason: undefined });
    expect(model(engine).rows[0]).toMatchObject({ selectable: false });
  });
});

describe("the note at the top", () => {
  it("says the workspace switch turned it on and where to turn it off", () => {
    const { html } = menu({ workspaceGodMode: true });
    expect(text(html)).toContain("GOD MODE is on for the whole workspace, so permission prompts are bypassed here. Choose another level below to use it here instead, or turn GOD MODE off for everything in Settings (General > Basics).");
  });

  it("says it is the bot's own level and how to leave it", () => {
    expect(text(menu({ mode: "full" }).html)).toContain("GOD MODE is on because it is the level chosen here. Choose another level below to turn it off.");
    // Antigravity calls its own Full "Auto (full access)".
    expect(model({ mode: "full", driverKind: "antigravityAgent" }).note).toBe("Auto (full access) is on because it is the level chosen here. Choose another level below to turn it off.");
  });

  it("is calm amber, never the red of a fault, and absent while GOD MODE is off", () => {
    for (const input of [{ workspaceGodMode: true }, { mode: "full" as const }]) {
      const { html } = menu(input);
      expect(html).toContain('data-testid="approval-god-mode-note"');
      expect(html).toContain("bg-warning/10");
      expect(html).not.toContain("danger");
    }
    const off = menu({ mode: "ask" });
    expect(off.html).not.toContain("approval-god-mode-note");
    expect(model({ mode: "ask" }).note).toBeUndefined();
  });

  it("names the Settings tab by the labels the Settings window shows", () => {
    setLocale("de");
    expect(model({ workspaceGodMode: true }).note).toContain(`(${t("settings.section.general")} > ${t("settings.tab.basics")})`);
    expect(model({ workspaceGodMode: true }).note).toContain("(Allgemein > Grundlagen)");
  });
});

describe("choosing GOD MODE", () => {
  it("hands the caller the same level bot settings is handed, once", () => {
    const { row, click, onSelect, onClose } = menu({ mode: "ask" });
    expect(godModeRow({ mode: "ask" }).selectable).toBe(true);
    click(row("full"));
    expect(onSelect).toHaveBeenCalledExactlyOnceWith("full");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("is the same row whether the picker is in the composer or on bot settings", () => {
    const pick = (props: Record<string, unknown>) => {
      const html = renderToStaticMarkup(createElement(ApprovalModeSelector, {
        approvalMode: "ask", providerName: "Claude", driverKind: "claudeAgent", onSelect: () => {}, defaultOpen: true, ...props,
      } as never));
      const start = html.indexOf('data-mode="full"');
      return html.slice(start, html.indexOf("</button>", start)).replace(/^[^>]*>/, "");
    };
    expect(pick({ quietFullAccess: true })).toBe(pick({ wide: true, menuDirection: "down" }));
    expect(text(pick({}))).toBe("GOD MODE Bypasses permission prompts. Runs edits and commands without stopping for your OK. Questions and requests for a secret still wait for you.");
  });

  it("goes through each surface's existing confirmation and nothing new", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const composer = read("./Composer.tsx");
    // The composer refuses an untrusted client before anything else, opens
    // the warning, and only its Confirm sends the grant, for this thread.
    expect(composer).toContain('if ((mode === "full" || mode === "custom") && !trustedThreadAccess) return;');
    expect(composer).toContain("setApprovalWarning({ mode, botId: modeBot.id, threadId: modeBot.threadId });");
    expect(composer).toContain('if (target?.mode !== "full" || !trustedThreadAccess) return;');
    expect(composer).toContain('patch: { approvalMode: "full", confirmFullAccess: true, approvePlan:');
    expect(composer.match(/confirmFullAccess: true/g)).toHaveLength(1);
    const settings = read("./bot-settings/PermissionsSection.tsx");
    expect(settings).toContain("onSelect={setApprovalMode}");
    expect(settings).toContain('dispatch({ type: "updateBot", botId: target, patch: { approvalMode: "full", confirmFullAccess: true, applyToAllThreads: allThreads } });');
    expect(settings.match(/confirmFullAccess: true/g)).toHaveLength(1);
  });

  it("reaches the server by the one bridge call bot settings makes", async () => {
    const granted = { id: "bot-1" } as never;
    const setMode = vi.fn().mockResolvedValue(granted);
    const request = vi.fn().mockResolvedValue({ bot: granted });
    // Bot settings: the bot's level.
    await persistBotUpdate("bot-1", { approvalMode: "full", confirmFullAccess: true, applyToAllThreads: true }, new AbortController().signal, request, { setMode });
    // The composer: the same call, scoped to the one conversation.
    await persistTaskApproval("bot-1", "thread-1", { approvalMode: "full", confirmFullAccess: true }, { setMode }, request);
    expect(setMode.mock.calls.map(([botId, mode]) => [botId, mode])).toEqual([["bot-1", "full"], ["bot-1", "full"]]);
    expect(setMode.mock.calls[0]![2]).toMatchObject({ allThreads: true });
    expect(setMode.mock.calls[1]![2]).toMatchObject({ threadId: "thread-1", threadOnly: true });
    // The level never travels over the HTTP API a bot's shell could call.
    for (const [, init] of request.mock.calls) expect(String((init as RequestInit | undefined)?.body ?? "")).not.toContain("full");
    // No confirmation, or no desktop bridge, and nothing is granted.
    setMode.mockClear();
    await expect(persistTaskApproval("bot-1", "thread-1", { approvalMode: "full" }, { setMode }, request)).rejects.toThrow("Confirm GOD MODE");
    await expect(persistTaskApproval("bot-1", "thread-1", { approvalMode: "full", confirmFullAccess: true }, undefined, request)).rejects.toThrow("packaged desktop");
    await expect(persistBotUpdate("bot-1", { approvalMode: "full", confirmFullAccess: true }, new AbortController().signal, request, undefined)).rejects.toThrow("packaged desktop");
    expect(setMode).not.toHaveBeenCalled();
  });

  it("does nothing when GOD MODE is already in force", () => {
    for (const input of [{ workspaceGodMode: true }, { mode: "full" as const }]) {
      const { row, click, onSelect, onClose, html } = menu(input);
      click(row("full"));
      expect(onSelect).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledOnce();
      expect(html).not.toContain("aria-disabled");
    }
  });
});

describe("where this client may not grant GOD MODE", () => {
  it("shows the row, not selectable, with where it can be turned on", () => {
    const row = godModeRow({ trustedModesAvailable: false });
    expect(row).toMatchObject({ mode: "full", checked: false, selectable: false });
    expect(row.reason).toBe("Can only be turned on in the Atomic desktop app on the computer running this workspace.");
    const { html, rows, click, onSelect, onClose } = menu({ trustedModesAvailable: false });
    const markup = renderToStaticMarkup(rows[0]!);
    expect(markup).toContain('aria-disabled="true"');
    expect(markup).toContain('aria-describedby="approval-level-full-reason"');
    expect(markup).toContain('id="approval-level-full-reason"');
    expect(text(markup)).toContain(row.reason);
    click(rows[0]);
    expect(onSelect).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    // The other levels are still there to choose.
    expect(html.match(/aria-disabled="true"/g)).toHaveLength(1);
  });

  it("says an engine with no Full of its own needs the workspace switch", () => {
    for (const trustedModesAvailable of [true, false]) {
      const row = godModeRow({ driverKind: "atomicEngine", providerName: "Atomic Engine", trustedModesAvailable });
      expect(row.selectable).toBe(false);
      expect(row.reason).toBe("Atomic Engine has no GOD MODE of its own. Turn on GOD MODE for the whole workspace in Settings (General > Basics).");
    }
  });

  it("says a shared workspace has no GOD MODE at all", () => {
    for (const driverKind of ["claudeAgent", "atomicEngine"]) {
      const row = godModeRow({ driverKind, godModeAvailable: false });
      expect(row.selectable).toBe(false);
      expect(row.reason).toBe("GOD MODE is not available on a shared workspace.");
    }
  });

  it("offers nothing elevated from a client that cannot grant it", () => {
    for (const driverKind of ["claudeAgent", "codex", "grokAgent", "cursorAgent", "opencodeGo", "antigravityAgent", "atomicEngine", "piAgent", ""]) {
      for (const mode of ["ask", "auto", "edits", "plan"] as const) {
        const { rows, click, onSelect } = menu({ driverKind, mode, trustedModesAvailable: false });
        expect(rows.map((item) => item.props["data-mode"])).not.toContain("custom");
        for (const item of rows) click(item);
        const chosen = onSelect.mock.calls.map(([picked]) => picked);
        expect(chosen, `${driverKind} ${mode}`).not.toContain("full");
        expect(chosen, `${driverKind} ${mode}`).not.toContain("custom");
      }
    }
  });

  it("keeps a Custom bot locked to the desktop app, GOD MODE included", () => {
    const { rows, click, onSelect, html } = menu({ driverKind: "codex", mode: "custom", trustedModesAvailable: false });
    for (const item of rows) click(item);
    expect(onSelect).not.toHaveBeenCalled();
    expect(text(html)).toContain("Custom approval must be changed in the local packaged desktop app.");
  });

  it("tells a Codex bot where Custom lives, now that GOD MODE has its own row", () => {
    expect(model({ driverKind: "codex", trustedModesAvailable: false }).footer).toBe("Custom is available in the packaged desktop app.");
    expect(model({ driverKind: "claudeAgent", trustedModesAvailable: false }).footer).toBeUndefined();
    expect(model({ driverKind: "codex" }).footer).toBeUndefined();
  });
});

describe("the other rows stay honest", () => {
  it("keeps Auto's line where the provider has no automatic review", () => {
    for (const workspaceGodMode of [true, false]) {
      const auto = model({ driverKind: "atomicEngine", workspaceGodMode }).rows.find((row) => row.mode === "auto")!;
      expect(auto.description).toBe("This provider has no automatic review; behaves like Ask");
    }
    expect(model({ driverKind: "claudeAgent" }).rows.find((row) => row.mode === "auto")!.description).toContain("Runs what it judges lower-risk");
  });

  it("offers Antigravity its own name for the level, and no second Auto", () => {
    const rows = model({ driverKind: "antigravityAgent" }).rows;
    expect(rows.map(({ mode, label }) => ({ mode, label }))).toEqual([
      { mode: "full", label: "Auto (full access)" },
      { mode: "ask", label: "Manual" },
      { mode: "edits", label: "Accept edits" },
    ]);
  });
});

describe("the Goal link", () => {
  it("points at the Goal control while GOD MODE is on, where there is one", () => {
    const onOpenGoal = vi.fn();
    const { all, click, onClose, onSelect, html } = menu({ workspaceGodMode: true }, { onOpenGoal });
    expect(text(html)).toContain("To keep working without stopping, set a Goal.");
    click(all.find((item) => item.props["data-testid"] === "approval-goal-hint"));
    expect(onOpenGoal).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("is absent on bot settings, and while GOD MODE is off", () => {
    expect(menu({ workspaceGodMode: true }).html).not.toContain("approval-goal-hint");
    expect(menu({ mode: "ask" }, { onOpenGoal: () => {} }).html).not.toContain("approval-goal-hint");
  });
});

describe("the picker's words in every language", () => {
  const KEYS = [
    "approvalMode.full.desc", "approvalMode.godMode.workspaceNote", "approvalMode.godMode.ownNote", "approvalMode.godMode.fallback",
    "approvalMode.godMode.needsDesktop", "approvalMode.godMode.engineUnsupported", "approvalMode.godMode.goalHint", "approvalMode.trustedLocalOnly",
  ] as const;
  it("are translated, keep GOD MODE in Latin script, and use no em dash", () => {
    const en = locales.en!;
    for (const [code, pack] of Object.entries(locales)) {
      for (const key of KEYS) {
        const value = pack[key];
        expect(value, `${code}: ${key}`).toBeTruthy();
        if (code !== "en" && code !== "pt") expect(value, `${code}: ${key}`).not.toBe(en[key]);
        expect(value, `${code}: ${key}`).not.toContain("\u2014");
        if (en[key]!.includes("GOD MODE")) expect(value, `${code}: ${key}`).toContain("GOD MODE");
      }
    }
  });

  it("no longer carry the strings the row replaced", () => {
    const en = locales.en as Record<string, string>;
    for (const key of ["approvalMode.godModeOn", "approvalMode.threadTrustedNotice", "approvalMode.antigravityLocalOnly"]) {
      expect(en[key], key).toBeUndefined();
    }
    expect(JSON.stringify(en)).not.toContain("Bypass permissions");
  });
});
