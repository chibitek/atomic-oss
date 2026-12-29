// The composer row's layout contract. Vitest runs in node with no layout
// engine, so these tests assert the class rules the row depends on, not
// pixels. The pixel check is scripts/verify-composer-layout.ts.
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { ApprovalMode } from "../../shared/approval-mode";
import { ApprovalModeSelector } from "./ApprovalModeSelector";
import { ComposerFullAccessBadge } from "./ComposerFullAccessBadge";
import { ComposerGoalControl } from "./ComposerGoalControl";
import { COMPOSER_FOLD_LABEL, COMPOSER_FOLD_TRIGGER, COMPOSER_POPOVER_ANCHOR, COMPOSER_POPOVER_PANEL } from "./ComposerPopover";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

function button(html: string, haspopup: string) {
  const match = new RegExp(`<button[^>]*aria-haspopup="${haspopup}"[^>]*>(.*?)</button>`, "s").exec(html);
  if (!match) throw new Error("no trigger rendered");
  const attribute = (name: string) => new RegExp(` ${name}="([^"]*)"`).exec(match[0])?.[1] ?? "";
  return {
    classes: attribute("class").split(/\s+/),
    title: attribute("title"),
    label: attribute("aria-label"),
    // Text the trigger draws, with the icon's markup removed.
    text: match[1]!.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, "").trim(),
  };
}

function trigger(props: Record<string, unknown>) {
  return button(renderToStaticMarkup(createElement(ApprovalModeSelector, {
    providerName: "Claude", driverKind: "claudeAgent", onSelect: () => {}, ...props,
  } as never)), "menu");
}

function goalTrigger(props: Record<string, unknown> = {}) {
  return button(renderToStaticMarkup(createElement(ComposerGoalControl, {
    botName: "Scout", busy: false, timedAvailable: true, draftText: "", onDraftText: () => {}, onSend: () => {}, ...props,
  } as never)), "dialog");
}

const MODES: ApprovalMode[] = ["auto", "ask", "edits", "plan", "full", "custom"];
const RUN = { runId: "run-1", goal: "Ship the release", status: "working", coordinatorBotId: "bot-1", coordinatorName: "Scout", turnCount: 2, maxTurns: 20, startedAt: 0 };

describe("composer mode trigger keeps its own box", () => {
  // The regression: "GOD MODE: On" was added inside a trigger fixed at w-8
  // (32px), so the text spilled over the paperclip and the computer chip.
  it("is never fixed to the icon box while it draws text", () => {
    for (const approvalMode of MODES) {
      for (const godMode of [false, true]) {
        for (const disabled of [false, true]) {
          for (const variant of [{}, { quietFullAccess: true }, { showLabel: true }, { showLabel: true, quietFullAccess: true }]) {
            const { classes, text } = trigger({ approvalMode, godMode, disabled, ...variant });
            const where = JSON.stringify({ approvalMode, godMode, disabled, ...variant });
            if (text) {
              expect(classes, where).not.toContain("w-8");
              expect(classes.some((name) => /^px-(?!0$)/.test(name)), where).toBe(true);
            } else {
              expect(classes, where).toContain("w-8");
            }
            expect(classes, where).toContain("shrink-0");
          }
        }
      }
    }
  });

  it("is the bare icon in the composer, with the level in the tooltip and the accessible name", () => {
    const full = trigger({ approvalMode: "full", quietFullAccess: true });
    expect(full.text).toBe("");
    expect(full.title).toBe("Full access active");
    expect(full.label).toBe("GOD MODE for Claude");
    expect(trigger({ approvalMode: "ask", quietFullAccess: true }).title).toBe("Manual");
  });
});

describe("composer Goal control keeps its own box", () => {
  it("sizes itself to its text and folds to the icon only inside a narrow composer", () => {
    for (const props of [{}, { run: RUN }, { run: { ...RUN, status: "paused" } }]) {
      const { classes, text } = goalTrigger(props);
      expect(text).not.toBe("");
      expect(classes).toEqual(expect.arrayContaining(COMPOSER_FOLD_TRIGGER.split(" ")));
      expect(classes).toContain("shrink-0");
      expect(classes).not.toContain("w-8");
    }
    // Folding is a container rule, so it cannot apply where no composer
    // container exists, and the icon box comes back together with the hide.
    expect(COMPOSER_FOLD_TRIGGER).toBe("px-2.5 @max-2xl/composer:w-8 @max-2xl/composer:px-0");
    expect(COMPOSER_FOLD_LABEL).toBe("whitespace-nowrap text-[12px] @max-2xl/composer:hidden");
    expect(read("./Composer.tsx")).toContain('"@container/composer relative z-[1] rounded-3xl bg-composer');
  });

  it("keeps the state in the tooltip and the accessible name when the text is folded away", () => {
    const idle = goalTrigger();
    expect(idle.text).toBe("Goal");
    expect(idle.label).toBe("Goal: none set. Set a goal for this conversation");
    const running = goalTrigger({ run: RUN });
    expect(running.text).toBe("Turn 3 of 20");
    expect(running.title).toBe("Working. Turn 3 of 20");
    expect(running.label).toBe("Goal: Working. Turn 3 of 20. Show the goal and its controls");
  });

  it("hangs its popover from the composer pill when the composer is narrow, never wider than it", () => {
    expect(COMPOSER_POPOVER_ANCHOR.split(" ")).toEqual(expect.arrayContaining(["relative", "shrink-0", "@max-2xl/composer:static"]));
    expect(COMPOSER_POPOVER_PANEL.split(" ")).toEqual(expect.arrayContaining(["absolute", "bottom-full", "left-0", "max-w-[100cqw]"]));
  });

  it("gives the full access badge the icon box, with no text to spill", () => {
    const badge = button(renderToStaticMarkup(createElement(ComposerFullAccessBadge, { botName: "Scout", workspaceOverride: true })), "dialog");
    expect(badge.text).toBe("");
    expect(badge.classes).toEqual(expect.arrayContaining(["size-8", "shrink-0"]));
    expect(badge.label).toBe("Full access (GOD MODE) is on for this conversation. Show what that means");
  });
});

describe("composer row degrades on purpose", () => {
  const composer = read("./Composer.tsx");

  it("wraps its controls instead of squeezing them", () => {
    expect(composer).toContain('<div className="flex flex-wrap items-end gap-1">');
    // Leading tools and send controls never shrink; the send controls stay
    // at the trailing edge when they take a line of their own.
    expect(composer).toContain('<div className="flex shrink-0 items-center gap-1">');
    expect(composer).toContain('<div className="ml-auto flex shrink-0 items-center gap-1">');
  });

  it("gives the text input a floor, so wrapping starts before it is unusable", () => {
    const editor = read("./MentionTextarea.tsx");
    expect(editor).toContain('className="mention-editor relative min-w-32 flex-1 self-center"');
    expect(editor).not.toContain("mention-editor relative min-w-0");
  });

  it("keeps the order: attach, goal and mode, computer, message, send controls", () => {
    const order = ['aria-label={t("composer.attach")}', "<ComposerSessionControls", "<PlaceChip", "<MentionTextarea", "<ComposerBusySendMode", "<ComposerTurnControls"]
      .map((marker) => composer.indexOf(marker));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("leads the bot controls with the goal, then the level picker, then the full access badge", () => {
    const controls = read("./ComposerSessionControls.tsx");
    const order = ["<ComposerGoalControl", "<ApprovalModeSelector", "<ComposerFullAccessBadge"].map((marker) => controls.indexOf(marker));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("shows nothing above the composer for a goal: the control carries it", () => {
    const chat = read("./ChatView.tsx");
    expect(chat).not.toContain("GoalBar");
    expect(chat).not.toContain("GodModeRun");
  });
});
