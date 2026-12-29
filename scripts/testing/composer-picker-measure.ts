// Drives the approval level picker on the isolated composer page: it is opened
// in every state GOD MODE can be in, the checked row and the fallback label are
// read from the page, the menu is measured (inside the composer, nothing
// spilling) at a phone width and a desktop width, and the GOD MODE row is
// clicked through to the action the composer dispatches.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { check, collect } from "./composer-layout-measure.ts";

const WIDTHS = [360, 980];
const LOCALES = ["en", "de"];
/** Daylight is the app's default skin; Midnight is the dark one. */
const SKINS = ["daylight", "midnight"];

interface PickerState {
  name: string;
  query: string;
  /** Saved under this name, in the default skin and English at 980px. */
  picture: string;
  godMode: "workspace" | "own" | "off";
  checked: string;
  /** The saved level, labelled as the one used when GOD MODE is off. */
  fallback?: string;
  /** Whether the GOD MODE row can be chosen, and the reason shown when not. */
  selectable: boolean;
  reason?: string;
  note?: string;
}

const STATES: PickerState[] = [
  {
    name: "workspace GOD MODE on, Atomic Engine, Manual saved", query: "god=1&workspace=1&trusted=1&engine=atomic",
    picture: "picker-godmode-workspace-on.png", godMode: "workspace", checked: "full", fallback: "ask", selectable: false,
    note: "GOD MODE is on for the whole workspace, so permission prompts are bypassed here. Choose another level below to use it here instead, or turn GOD MODE off for everything in Settings (General > Basics).",
  },
  {
    name: "this conversation's own level is GOD MODE", query: "mode=full&god=1&trusted=1",
    picture: "picker-godmode-bot-full.png", godMode: "own", checked: "full", selectable: false,
    note: "GOD MODE is on because it is the level chosen here. Choose another level below to turn it off.",
  },
  {
    name: "GOD MODE off, desktop app may grant it", query: "trusted=1",
    picture: "picker-godmode-off-selectable.png", godMode: "off", checked: "ask", selectable: true,
  },
  {
    name: "GOD MODE off, this client may not grant it", query: "",
    picture: "picker-godmode-off-not-allowed.png", godMode: "off", checked: "ask", selectable: false,
    reason: "Can only be turned on in the Atomic desktop app on the computer running this workspace.",
  },
  {
    name: "GOD MODE off, engine has none of its own", query: "trusted=1&engine=atomic",
    picture: "picker-godmode-off-engine-unsupported.png", godMode: "off", checked: "ask", selectable: false,
    reason: "Atomic Engine has no GOD MODE of its own. Turn on GOD MODE for the whole workspace in Settings (General > Basics).",
  },
  {
    name: "GOD MODE off, shared workspace", query: "trusted=1&shared=1",
    picture: "picker-godmode-off-shared-workspace.png", godMode: "off", checked: "ask", selectable: false,
    reason: "GOD MODE is not available on a shared workspace.",
  },
];

/** Runs in the page: what the open menu says about each row. */
function readMenu() {
  const menu = document.querySelector('[role="menu"]')!;
  const rows = [...menu.querySelectorAll('[role="menuitemradio"]')].map((row) => ({
    mode: row.getAttribute("data-mode"),
    checked: row.getAttribute("aria-checked") === "true",
    disabled: row.getAttribute("aria-disabled") === "true",
    checkmark: row.querySelector("svg.lucide-check") !== null,
    fallback: row.querySelector('[data-testid="approval-fallback-level"]')?.textContent ?? null,
    reason: row.querySelector('[id$="-reason"]')?.textContent ?? null,
  }));
  const note = menu.querySelector('[data-testid="approval-god-mode-note"]');
  const color = note ? getComputedStyle(note.querySelector("p")!).color : null;
  return {
    godMode: menu.getAttribute("data-god-mode"), rows,
    note: note?.querySelector("p")?.textContent ?? null,
    noteIsInk: color === getComputedStyle(menu.querySelector('[role="menuitemradio"] span span')!).color,
    goalHint: menu.querySelector('[data-testid="approval-goal-hint"]')?.textContent ?? null,
  };
}

/** Runs in the page: the WCAG contrast of every piece of text in the open
 * menu on the ground it is painted on, and of the note's bolt on the note. */
function menuPaint(): { text: Array<{ what: string; ratio: number }>; bolt: number | null } {
  const channel = (value: number) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
  const contrast = (one: number[], two: number[]) => {
    const [a, b] = [luminance(one), luminance(two)];
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  };
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  const painted = (colors: string[]) => {
    context.clearRect(0, 0, 1, 1);
    for (const color of colors) { context.fillStyle = color; context.fillRect(0, 0, 1, 1); }
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  /** Every background from the page down to this element, outermost first. */
  const grounds = (element: Element) => {
    const stack: string[] = [];
    for (let at: Element | null = element; at; at = at.parentElement) stack.unshift(getComputedStyle(at).backgroundColor);
    return stack;
  };
  const menu = document.querySelector('[role="menu"]')!;
  const texts = [...menu.querySelectorAll("div, p, span, button")].filter((element) =>
    [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent!.trim()));
  const text = texts.map((element) => {
    const ground = painted(grounds(element));
    return { what: element.textContent!.trim().slice(0, 48), ratio: contrast(painted([...grounds(element), getComputedStyle(element).color]), ground) };
  });
  const bolt = menu.querySelector('[data-testid="approval-god-mode-note"] svg');
  return { text, bolt: bolt ? contrast(painted([...grounds(bolt), getComputedStyle(bolt).color]), painted(grounds(bolt))) : null };
}

export async function measureComposerPicker(previewUrl: string, outputDir: string) {
  const playwrightPath = process.env.OMB_VERIFY_PLAYWRIGHT;
  if (!playwrightPath) throw new Error("Set OMB_VERIFY_PLAYWRIGHT to an installed Playwright module for --measure.");
  const { chromium } = await import(playwrightPath);
  await mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  /** contrast: the lowest ratio measured for any text, and for the note's bolt. */
  const results = { menus: 0, interactions: 0, contrast: { text: 21, bolt: 21 }, screenshots: [] as string[] };
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    const trigger = page.locator('[data-testid="approval-mode-trigger"]');
    const menu = page.locator('[role="menu"]');
    const row = (mode: string) => menu.locator(`[role="menuitemradio"][data-mode="${mode}"]`);
    const actions = () => page.evaluate(() => (window as unknown as { __actions: unknown[] }).__actions);
    const openPicker = async (query: string) => {
      await page.goto(`${previewUrl}?${query}`);
      // The packaged desktop bridge answers asynchronously; the column says
      // when the composer knows which client it is.
      await page.waitForSelector('[data-testid="composer-column"][data-ready="true"] .bg-composer');
      await trigger.click();
      await menu.waitFor();
    };
    const shot = async (name: string) => {
      const layout = await page.evaluate(collect);
      const top = Math.max(0, Math.min(layout.popover?.top ?? layout.pill.top, layout.pill.top) - 24);
      const file = path.join(outputDir, name);
      await page.screenshot({ path: file, clip: { x: 0, y: top, width: Math.min(1100, Math.max(layout.column.right + 24, 420)), height: 820 - top } });
      results.screenshots.push(file);
    };

    // 1. Every state at a phone width and a desktop width, in both skins and
    // two languages: laid out inside the composer, and saying what is true.
    for (const state of STATES) for (const width of WIDTHS) for (const locale of LOCALES) for (const skin of SKINS) {
      const where = `${state.name} | ${width}px | ${locale} | ${skin}`;
      await openPicker(`${state.query}&width=${width}&locale=${locale}&skin=${skin}`);
      check(where, await page.evaluate(collect));
      const seen = await page.evaluate(readMenu);
      assert.equal(seen.godMode, state.godMode, `${where}: which GOD MODE is in force`);
      assert.equal(seen.rows[0]?.mode, "full", `${where}: GOD MODE is the first row`);
      assert.deepEqual(seen.rows.filter((item) => item.checked).map((item) => item.mode), [state.checked], `${where}: the checked row`);
      assert.deepEqual(seen.rows.filter((item) => item.checkmark).map((item) => item.mode), [state.checked], `${where}: the checkmark`);
      assert.deepEqual(seen.rows.filter((item) => item.fallback).map((item) => item.mode), state.fallback ? [state.fallback] : [], `${where}: the fallback label`);
      assert.equal(seen.rows[0]!.disabled, state.godMode === "off" && !state.selectable, `${where}: whether GOD MODE can be chosen`);
      assert.equal(seen.note !== null, state.godMode !== "off", `${where}: the note`);
      if (seen.note) assert.ok(seen.noteIsInk, `${where}: the note is not in the ink colour`);
      // The Goal link belongs to the note, so it shows exactly when GOD MODE is on.
      assert.equal(seen.goalHint !== null, state.godMode !== "off", `${where}: the Goal link`);
      if (locale === "en") {
        assert.equal(seen.note, state.note ?? null, `${where}: the note's words`);
        assert.equal(seen.rows[0]!.reason, state.reason ?? null, `${where}: the reason`);
        if (state.fallback) assert.equal(seen.rows.find((item) => item.fallback)!.fallback, "Used when GOD MODE is off");
      }
      results.menus++;
      if (locale === "en" && skin === "daylight") await shot(width === 980 ? state.picture : state.picture.replace(".png", "-360.png"));
      if (state === STATES[0] && width === 980 && locale === "en" && skin === "midnight") await shot("picker-godmode-dark.png");
      if (state === STATES[0] && width === 980 && locale === "de" && skin === "daylight") await shot("picker-godmode-de.png");
      if (state === STATES[0] && width === 360 && locale === "de" && skin === "daylight") await shot("picker-godmode-de-360.png");
    }

    // 1b. Every word in the menu reads on its ground in every skin (4.5:1),
    // and the note's amber bolt reads on the note (3:1, a non-text mark).
    for (const skin of ["chibitek", "midnight", "atelier", "foundry", "lagoon", "graphite", "linen", "dusk", "daylight"]) {
      for (const state of STATES) {
        await openPicker(`${state.query}&width=980&skin=${skin}`);
        const paint = await page.evaluate(menuPaint);
        for (const item of paint.text) {
          assert.ok(item.ratio >= 4.5, `${skin} | ${state.name}: "${item.what}" measures ${item.ratio.toFixed(2)}:1`);
          results.contrast.text = Math.min(results.contrast.text, Number(item.ratio.toFixed(2)));
        }
        if (paint.bolt !== null) {
          assert.ok(paint.bolt >= 3, `${skin} | ${state.name}: the note's bolt measures ${paint.bolt.toFixed(2)}:1`);
          results.contrast.bolt = Math.min(results.contrast.bolt, Number(paint.bolt.toFixed(2)));
        }
      }
    }

    // 2. Choosing GOD MODE where this client may grant it: the existing
    // warning opens, and only its Confirm sends the grant, for this thread.
    await openPicker("trusted=1&width=980");
    await row("full").click();
    await menu.waitFor({ state: "detached" });
    const warning = page.locator('[role="alertdialog"]');
    await warning.waitFor();
    assert.deepEqual(await actions(), [], "nothing is sent before the warning is confirmed");
    const confirmShot = path.join(outputDir, "picker-godmode-confirm.png");
    await page.screenshot({ path: confirmShot });
    results.screenshots.push(confirmShot);
    await warning.getByRole("button").first().click();
    await warning.waitFor({ state: "detached" });
    assert.deepEqual(await actions(), [], "cancelling the warning grants nothing");
    await trigger.click();
    await row("full").click();
    await warning.waitFor();
    await warning.getByRole("button").last().click();
    await warning.waitFor({ state: "detached" });
    assert.deepEqual(await actions(), [{
      type: "updateTask", botId: "fixture-bot", threadId: "fixture-thread",
      patch: { approvalMode: "full", confirmFullAccess: true, approvePlan: false },
    }]);
    results.interactions += 2;

    // 3. Where it may not be granted, the row is read but does nothing.
    for (const query of ["width=980", "trusted=1&engine=atomic&width=980", "trusted=1&shared=1&width=980"]) {
      await openPicker(query);
      // force: Playwright will not click an aria-disabled element, a person can.
      await row("full").click({ force: true });
      await menu.waitFor({ state: "detached" });
      await page.waitForTimeout(100);
      assert.equal(await warning.count(), 0, `${query}: no confirmation opens`);
      assert.deepEqual(await actions(), [], `${query}: nothing is sent`);
      results.interactions++;
    }

    // 4. While GOD MODE is on, its row is inert, another level can still be
    // saved for afterwards, and the Goal link opens the Goal control.
    await openPicker("god=1&workspace=1&trusted=1&engine=atomic&width=980");
    await row("full").click();
    await menu.waitFor({ state: "detached" });
    assert.deepEqual(await actions(), []);
    await trigger.click();
    await row("plan").click();
    assert.deepEqual(await actions(), [{
      type: "updateTask", botId: "fixture-bot", threadId: "fixture-thread", patch: { approvalMode: "plan", approvePlan: false },
    }]);
    await trigger.click();
    await menu.locator('[data-testid="approval-goal-hint"]').click();
    await menu.waitFor({ state: "detached" });
    const goalForm = page.locator('[role="dialog"]');
    await goalForm.waitFor();
    assert.equal(await goalForm.getByLabel("What is the goal?").count(), 1, "the Goal link opens the Goal form");
    check("goal form opened from the picker", await page.evaluate(collect));
    await shot("picker-godmode-goal-link.png");
    results.interactions += 3;

    // 5. Keyboard: the trigger opens the menu, the rows are reachable, and the
    // row that cannot be chosen still takes focus so its reason is announced.
    await openPicker("width=980");
    assert.equal(await row("full").getAttribute("aria-describedby"), "approval-level-full-reason");
    await row("full").focus();
    assert.ok(await row("full").evaluate((element: Element) => element === document.activeElement), "the GOD MODE row takes focus while it cannot be chosen");
    results.interactions++;

    assert.deepEqual(errors, [], "the page threw");
    return results;
  } finally {
    await browser.close();
  }
}
