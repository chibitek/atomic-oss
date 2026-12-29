// Drives the isolated composer page in a real browser: every state of the row
// is laid out and measured (nothing overlaps, nothing reaches past the
// composer, no text spills out of its control), the Goal control is clicked
// through, and what it sends is compared with the exact command expected.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const GOAL = "Move the billing export to the new report service";
const WIDTHS = [360, 720, 980];
const LOCALES = ["en", "de"];
const SKINS = ["midnight", "light"];
/** Row states: a name and the query that produces it. */
const STATES: Array<[string, string]> = [
  ["idle, full access on", "god=1&workspace=1"],
  ["idle, full access on by the bot's own level", "god=1"],
  ["idle, full access off", ""],
  ["turn-limited goal running", "goal=turns"],
  ["turn-limited goal running, full access on", "goal=turns&god=1&workspace=1"],
  ["goal paused", "goal=turns&goalstatus=paused"],
  ["goal at its turn limit", "goal=turns&goalstatus=limit-reached"],
  ["goal paused while the bot answers", "busy=1&steer=1&goal=turns&goalstatus=paused"],
  ["timed run running", "goal=timed&god=1&workspace=1"],
  ["bot working with a goal running", "busy=1&steer=1&goal=turns&god=1&workspace=1"],
  ["bot working with a timed run and an attachment", "busy=1&steer=1&goal=timed&god=1&workspace=1&attach=1"],
];

interface Box { name: string; left: number; top: number; right: number; bottom: number; spill: number }

/** Runs in the page: the boxes of the row's controls and of any open popover. */
export function collect(): { column: Box; pill: Box; controls: Box[]; popover: Box | null; inside: Box[]; pageOverflow: number } {
  const box = (element: Element, name: string): Box => {
    const rect = element.getBoundingClientRect();
    const html = element as HTMLElement;
    return { name, left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, spill: html.scrollWidth - html.clientWidth };
  };
  const visible = (element: Element) => {
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 && getComputedStyle(element).visibility !== "hidden";
  };
  const label = (element: Element) => element.getAttribute("data-testid") ?? element.getAttribute("aria-label") ?? element.textContent?.trim().slice(0, 40) ?? element.tagName;
  const column = document.querySelector('[data-testid="composer-column"]')!;
  const pill = column.querySelector(".bg-composer")!;
  const popover = column.querySelector('[role="dialog"], [role="menu"]');
  const controls = [...pill.querySelectorAll("button, .mention-editor")]
    .filter((element) => visible(element) && !popover?.contains(element) && !element.closest(".mention-editor button"));
  const inside = popover ? [...popover.querySelectorAll("button, input:not(.sr-only), textarea, label > span, p")].filter(visible) : [];
  return {
    column: box(column, "column"), pill: box(pill, "composer"),
    controls: controls.map((element) => box(element, label(element))),
    popover: popover ? box(popover, "popover") : null,
    inside: inside.map((element) => box(element, label(element))),
    pageOverflow: document.documentElement.scrollWidth - window.innerWidth,
  };
}

export function check(where: string, layout: ReturnType<typeof collect>) {
  const { pill, controls, popover, inside } = layout;
  assert.ok(layout.pageOverflow <= 0, `${where}: the page scrolls sideways by ${layout.pageOverflow}px`);
  assert.ok(pill.left >= layout.column.left - 0.5 && pill.right <= layout.column.right + 0.5, `${where}: the composer is wider than its column`);
  for (const control of controls) {
    assert.ok(control.left >= pill.left - 0.5 && control.right <= pill.right + 0.5, `${where}: "${control.name}" reaches past the composer`);
    assert.ok(control.spill <= 1, `${where}: the text of "${control.name}" spills ${control.spill}px out of it`);
  }
  for (let a = 0; a < controls.length; a++) {
    for (let b = a + 1; b < controls.length; b++) {
      const [one, two] = [controls[a]!, controls[b]!];
      const overlapX = Math.min(one.right, two.right) - Math.max(one.left, two.left);
      const overlapY = Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top);
      assert.ok(overlapX <= 0.5 || overlapY <= 0.5, `${where}: "${one.name}" overlaps "${two.name}" by ${overlapX.toFixed(1)}x${overlapY.toFixed(1)}px`);
    }
  }
  if (!popover) return;
  assert.ok(popover.left >= pill.left - 0.5 && popover.right <= pill.right + 0.5, `${where}: the popover reaches past the composer (${popover.left}..${popover.right} in ${pill.left}..${pill.right})`);
  assert.ok(popover.top >= 0, `${where}: the popover is cut off at the top`);
  assert.ok(popover.bottom <= pill.top + 0.5, `${where}: the popover covers the composer`);
  for (const item of inside) {
    assert.ok(item.left >= popover.left - 0.5 && item.right <= popover.right + 0.5, `${where}: "${item.name}" reaches past the popover`);
    assert.ok(item.spill <= 1, `${where}: the text of "${item.name}" spills ${item.spill}px out of it`);
  }
}

/** Runs in the page: the full access badge as painted. `bolt` is the WCAG
 * contrast of the bolt on its disc, `disc` that of the disc on the composer,
 * `solid` whether the disc is an opaque fill, and `others` how many other
 * controls in the row are filled the same way (none should be). */
function badgePaint(): { bolt: number; disc: number; solid: boolean; others: number } {
  const channel = (value: number) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  const luminance = ([r, g, b]: number[]) => 0.2126 * channel(r!) + 0.7152 * channel(g!) + 0.0722 * channel(b!);
  const contrast = (one: number, two: number) => (Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  /** The colours painted in order, as the one opaque pixel they add up to. */
  const painted = (...colors: string[]) => {
    context.clearRect(0, 0, 1, 1);
    for (const color of colors) { context.fillStyle = color; context.fillRect(0, 0, 1, 1); }
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const pill = document.querySelector('[data-testid="composer-column"] .bg-composer')!;
  const disc = document.querySelector('[data-testid="composer-full-access-badge"] span')!;
  const ground = getComputedStyle(pill).backgroundColor;
  const fill = getComputedStyle(disc).backgroundColor;
  const discPixel = painted(ground, fill);
  const alone = painted(fill);
  const others = [...pill.querySelectorAll("button, button span")].filter((element) => {
    if (element.closest('[data-testid="composer-full-access-badge"], [role="dialog"], [role="menu"]')) return false;
    return getComputedStyle(element).backgroundColor === fill;
  }).length;
  return {
    bolt: contrast(luminance(painted(getComputedStyle(disc).color)), luminance(discPixel)),
    disc: contrast(luminance(discPixel), luminance(painted(ground))),
    solid: alone[3] === 255,
    others,
  };
}

export async function measureComposerLayout(previewUrl: string, outputDir: string) {
  const playwrightPath = process.env.OMB_VERIFY_PLAYWRIGHT;
  if (!playwrightPath) throw new Error("Set OMB_VERIFY_PLAYWRIGHT to an installed Playwright module for --measure.");
  const { chromium } = await import(playwrightPath);
  await mkdir(outputDir, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const results = { layouts: 0, popovers: 0, interactions: 0, contrast: {} as Record<string, number>, screenshots: [] as string[] };
  try {
    const context = await browser.newContext({ viewport: { width: 1100, height: 820 }, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    const open = async (query: string) => {
      await page.goto(`${previewUrl}?${query}`);
      await page.waitForSelector('[data-testid="composer-column"] .bg-composer');
    };
    const goal = page.locator('[data-testid="composer-goal-control"]');
    const badge = page.locator('[data-testid="composer-full-access-badge"]');
    const dialog = page.locator('[role="dialog"]');
    const sent = () => page.evaluate(() => (window as unknown as { __sent: unknown[] }).__sent);
    const composerText = () => page.locator(".mention-editor textarea").inputValue();
    const shot = async (name: string) => {
      const layout = await page.evaluate(collect);
      const top = Math.max(0, Math.min(layout.popover?.top ?? layout.pill.top, layout.pill.top) - 24);
      const file = path.join(outputDir, name);
      await page.screenshot({ path: file, clip: { x: 0, y: top, width: Math.min(1100, Math.max(layout.column.right + 24, 420)), height: 820 - top } });
      results.screenshots.push(file);
    };

    // 1. Every row state at every width, skin and locale, closed and with each popover open.
    for (const width of WIDTHS) for (const locale of LOCALES) for (const skin of SKINS) for (const [state, query] of STATES) {
      const where = `${state} | ${width}px | ${locale} | ${skin}`;
      await open(`${query}&width=${width}&locale=${locale}&skin=${skin}&text=${encodeURIComponent(GOAL)}`);
      check(where, await page.evaluate(collect));
      results.layouts++;
      assert.equal(await page.locator('[data-testid="composer-column"]').getByText("GOD MODE").count(), 0, `${where}: the composer still says GOD MODE`);
      assert.equal(await badge.count(), query.includes("god=1") ? 1 : 0, `${where}: full access badge`);
      await goal.click();
      await dialog.waitFor();
      check(`${where} | goal popover`, await page.evaluate(collect));
      results.popovers++;
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      if (query.includes("god=1")) {
        await badge.click();
        await dialog.waitFor();
        check(`${where} | full access popover`, await page.evaluate(collect));
        results.popovers++;
      }
    }

    // 2. The full access badge is a solid disc in every skin: the bolt reads on
    // the disc and the disc reads on the composer (4.5:1 each, above the 3:1 a
    // non-text mark needs), and nothing else in the row is filled like it, with
    // a goal running or not.
    for (const skin of ["chibitek", "midnight", "atelier", "foundry", "lagoon", "graphite", "linen", "dusk", "daylight"]) {
      for (const state of ["", "&goal=turns", "&goal=turns&goalstatus=paused", "&goal=timed", "&busy=1&steer=1&goal=turns"]) {
        for (const width of [360, 900]) {
          await open(`god=1&workspace=1&skin=${skin}&width=${width}${state}`);
          const paint = await page.evaluate(badgePaint);
          const where = `${skin}${state} at ${width}px`;
          assert.ok(paint.solid, `${where}: the full access disc is not a solid fill`);
          assert.ok(paint.bolt >= 4.5, `${where}: the bolt measures ${paint.bolt.toFixed(2)}:1 on its disc`);
          assert.ok(paint.disc >= 4.5, `${where}: the disc measures ${paint.disc.toFixed(2)}:1 on the composer`);
          assert.equal(paint.others, 0, `${where}: another control is filled like the full access badge`);
          results.contrast[skin] = Number(paint.bolt.toFixed(2));
        }
      }
    }

    // 3. Keyboard and screen reader: name, focus, Escape, labels.
    await open(`width=900&text=${encodeURIComponent(GOAL)}`);
    assert.equal(await goal.getAttribute("aria-label"), "Goal: none set. Set a goal for this conversation");
    assert.equal(await goal.getAttribute("aria-expanded"), "false");
    await goal.focus();
    await page.keyboard.press("Enter");
    await dialog.waitFor();
    assert.equal(await goal.getAttribute("aria-expanded"), "true");
    const objective = dialog.getByLabel("What is the goal?");
    assert.ok(await objective.evaluate((element: Element) => element === document.activeElement), "the goal field takes focus when the form opens");
    assert.equal(await objective.inputValue(), GOAL, "the composer's text becomes the goal");
    assert.equal(await dialog.getByLabel("How many turns?").inputValue(), "20");
    assert.ok(await dialog.getByLabel("No time limit").isChecked());
    for (const hours of ["1 h", "2 h", "4 h", "8 h"]) assert.ok(await dialog.getByLabel(hours, { exact: true }).isDisabled(), `${hours} is off while GOD MODE is off`);
    assert.equal(await dialog.getByText("Timed runs need GOD MODE turned on in Settings.").count(), 1);
    // Tab order follows the form: goal, length, turns, done when, Cancel, Start.
    const order: string[] = [];
    for (let step = 0; step < 5; step++) {
      await page.keyboard.press("Tab");
      order.push(await page.evaluate(() => { const a = document.activeElement as HTMLInputElement; return a.type === "radio" ? "length" : a.labels?.[0]?.textContent ?? a.textContent ?? ""; }));
    }
    assert.deepEqual(order, ["length", "How many turns?", "Done when (optional)", "Cancel", "Start"]);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await goal.evaluate((element: Element) => element === document.activeElement), "Escape hands focus back to the Goal control");
    assert.equal(await composerText(), GOAL, "closing the form leaves the draft alone");
    // Cancel after editing the goal still leaves the draft alone.
    await goal.click();
    await dialog.getByLabel("What is the goal?").fill("Something else entirely");
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(await composerText(), GOAL);
    assert.deepEqual(await sent(), []);
    // A click outside closes it too.
    await goal.click();
    await dialog.waitFor();
    await page.mouse.click(1000, 40);
    await dialog.waitFor({ state: "detached" });
    results.interactions += 4;

    // 4. Start sends exactly the command, by the path a typed message takes.
    await goal.click();
    await dialog.getByRole("button", { name: "Start" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await sent(), [{ type: "send", text: `/goal --turns 20 ${GOAL}` }]);
    assert.equal((await composerText()).trim(), "", "the text that became the goal leaves the composer");

    await open("width=900");
    await goal.click();
    assert.ok(await dialog.getByRole("button", { name: "Start" }).isDisabled(), "an empty goal cannot start");
    await dialog.getByLabel("What is the goal?").fill('Rename "foo" to bar');
    await dialog.getByLabel("How many turns?").fill("0");
    assert.ok(await dialog.getByRole("button", { name: "Start" }).isDisabled());
    assert.equal(await dialog.getByText("Enter a whole number of turns from 1 to 1000.").count(), 1);
    await dialog.getByLabel("How many turns?").fill("7");
    await dialog.getByLabel("Done when (optional)").fill("every test passes");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(await sent(), [{ type: "send", text: '/goal --turns 7 --done "every test passes" Rename "foo" to bar' }]);

    await open(`width=900&god=1&workspace=1&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    await dialog.getByText("4 h", { exact: true }).click();
    assert.ok(await dialog.getByLabel("How many turns?").isDisabled(), "a timed run has no turn limit to set");
    assert.equal(await dialog.getByText("A timed run goes by the clock, so it has no turn limit.").count(), 1);
    await dialog.getByLabel("Done when (optional)").fill('the "done" label is set');
    await dialog.getByRole("button", { name: "Start" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: `/godmode --hours 4 --done 'the "done" label is set' ${GOAL}` }]);

    await open(`width=900&busy=1&steer=1&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    assert.ok(await dialog.getByRole("button", { name: "Start" }).isDisabled(), "a goal cannot start while the bot is in a turn");
    assert.equal(await dialog.getByText("Beacon Engineering is still working. Start the goal when this reply finishes.").count(), 1);

    // A refused start brings the draft and the form back.
    await open(`width=900&refuse=1&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    await dialog.getByRole("button", { name: "Start" }).click();
    await dialog.waitFor();
    assert.equal(await composerText(), GOAL, "a refused start gives the draft back");
    assert.equal(await dialog.getByLabel("What is the goal?").inputValue(), GOAL);
    results.interactions += 6;

    // 5. An open goal: the capsule, and the command behind each button.
    await open("width=900&goal=turns");
    assert.equal(await goal.getAttribute("aria-label"), "Goal: Working. Turn 3 of 20. Show the goal and its controls");
    assert.equal((await goal.innerText()).trim(), "Turn 3 of 20");
    await goal.click();
    assert.equal(await dialog.getByTestId("composer-goal-start").count(), 0, "no second goal can be started while one is open");
    await dialog.getByRole("button", { name: "Pause goal" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/goal pause" }]);
    await goal.click();
    await dialog.getByRole("button", { name: "Stop goal" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/goal pause" }], "Stop asks first");
    await dialog.getByRole("button", { name: "Keep going" }).click();
    await dialog.getByRole("button", { name: "Stop goal" }).click();
    await dialog.getByRole("button", { name: "Stop goal" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/goal pause" }, { type: "send", text: "/goal stop" }]);

    await open("width=900&goal=turns&goalstatus=paused");
    assert.equal((await goal.innerText()).trim(), "Paused");
    await goal.click();
    await dialog.getByRole("button", { name: "Resume goal" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/goal resume" }]);

    await open("width=900&busy=1&steer=1&goal=turns&goalstatus=paused");
    await goal.click();
    assert.ok(await dialog.getByRole("button", { name: "Resume goal" }).isDisabled(), "a goal cannot resume while the bot is in a turn");
    assert.equal(await dialog.getByText("Beacon Engineering is still working. Resume the goal when this reply finishes.").count(), 1);

    await open("width=900&goal=turns&goalstatus=limit-reached");
    await goal.click();
    await dialog.getByRole("button", { name: "Give it 20 more turns" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/goal resume --turns 40" }]);

    await open("width=900&goal=timed&god=1&workspace=1");
    assert.match((await goal.innerText()).trim(), /^1:4[12]:\d\d$/, "a timed run shows its countdown");
    const before = (await goal.innerText()).trim();
    await page.waitForTimeout(1300);
    assert.notEqual((await goal.innerText()).trim(), before, "the countdown runs");
    await goal.click();
    assert.equal(await dialog.getByRole("button", { name: "Pause goal" }).count(), 0, "a timed run has no pause");
    assert.equal(await dialog.getByText("What it approved for you").count(), 1);
    await dialog.getByRole("button", { name: "Stop goal" }).click();
    assert.deepEqual(await sent(), [{ type: "send", text: "/godmode stop" }]);
    results.interactions += 5;

    // 6. Full access: the badge and its note when on, nothing when off.
    await open("width=900&god=1&workspace=1");
    assert.equal(await badge.getAttribute("aria-label"), "Full access (GOD MODE) is on for this conversation. Show what that means");
    await badge.click();
    assert.equal(await dialog.getByText("GOD MODE is on for the whole workspace. Turn it off in Settings.").count(), 1);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await badge.evaluate((element: Element) => element === document.activeElement));
    await open("width=900&god=1");
    await badge.click();
    assert.equal(await dialog.getByText("This is the level chosen for this bot. Change it with the level picker next to this badge.").count(), 1);
    await open("width=900");
    assert.equal(await badge.count(), 0);
    assert.equal(await page.getByText(/GOD MODE|Full access/).count(), 0, "nothing about GOD MODE when full access is off");
    results.interactions += 3;

    // 7. Pictures.
    await open("width=900&skin=light&god=1&workspace=1");
    await shot("goal-idle-godmode-on.png");
    await open("width=900&skin=light");
    await shot("goal-idle-godmode-off.png");
    await open(`width=900&skin=light&god=1&workspace=1&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    await dialog.getByText("2 h", { exact: true }).click();
    await dialog.getByLabel("Done when (optional)").fill("every existing test passes");
    await shot("goal-popover.png");
    await open(`width=900&skin=light&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    await shot("goal-popover-godmode-off.png");
    await open("width=900&skin=light&goal=turns&god=1&workspace=1");
    await goal.click();
    await shot("goal-running.png");
    await open("width=900&skin=light&goal=turns");
    await goal.click();
    await shot("goal-running-full-access-off.png");
    await open("width=900&skin=light&goal=timed&god=1&workspace=1");
    await goal.click();
    await dialog.getByText("What it approved for you").click();
    await shot("goal-timed-running.png");
    await open("width=900&skin=light&god=1&workspace=1");
    await badge.click();
    await shot("goal-full-access-note.png");
    await open(`width=360&skin=light&god=1&workspace=1&text=${encodeURIComponent(GOAL)}`);
    await goal.click();
    await shot("goal-narrow.png");
    await open("width=360&skin=light&locale=de&busy=1&steer=1&goal=turns&god=1&workspace=1");
    await shot("goal-narrow-working-de.png");
    await open("width=900&locale=de&god=1&workspace=1&text=Die%20Abrechnung%20umziehen");
    await goal.click();
    await shot("goal-popover-de-dark.png");
    await open("width=900&busy=1&steer=1&goal=turns&god=1&workspace=1");
    await goal.click();
    await shot("goal-dark.png");

    assert.deepEqual(errors, [], "the page threw");
    return results;
  } finally {
    await browser.close();
  }
}
