// Assert the first-run workflow against a handle from `control-omb ui launch`.
// The handle gate refuses live-app URLs and stopped fixtures. All profile,
// bot and onboarding writes below stay inside that launch's disposable home.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runControlOmb } from "./control-omb.ts";
import { TOUR_STEPS } from "../src/lib/guided-tour.ts";

const handle = process.argv[2];
if (!handle) throw new Error("Usage: node --experimental-strip-types scripts/verify-onboarding-ui.ts /path/to/fixture/ui.json");
const ui = (verb: string, ...args: string[]) => runControlOmb(["ui", verb, "--ui", handle, ...args]) as Promise<Record<string, any>>;
const evaluate = async (js: string) => (await ui("eval", "--js", js)).result;
const click = async (name: string) => {
  // Let the 320ms spotlight transition land before sending a real pointer
  // click; the browser CLI does not wait for moving controls to stabilize.
  await delay(400);
  return ui("click", "--name", name);
};
const type = (name: string, text: string) => ui("type", "--name", name, "--text", text);
const snapshot = async () => (await ui("snapshot")).snapshot as string;
const config = () => evaluate("fetch('/api/config').then(r => r.json())");
const poll = async (read: () => Promise<unknown>, expected: unknown, label: string) => {
  const end = Date.now() + 15_000;
  let result;
  do {
    result = await read();
    if (JSON.stringify(result) === JSON.stringify(expected)) return;
    await delay(100);
  } while (Date.now() < end);
  assert.deepEqual(result, expected, label);
};
const textVisible = (text: string) => poll(async () => (await snapshot()).includes(text), true, text);
const evidence = resolve(".omb-scratch/verify-evidence/onboarding");
mkdirSync(evidence, { recursive: true });
const screenshot = (name: string) => ui("screenshot", "--out", resolve(evidence, `${name}.png`));
const openSettings = async () => {
  await click("Onboarding fixture");
  await click("Settings");
  await textVisible("Replay welcome tour");
};
const holdConfigWrite = () => evaluate(`(() => {
  const original = window.fetch.bind(window);
  window.heldWrites = 0;
  window.fetch = (input, init) => {
    if (String(input) === '/api/config' && init?.method === 'PUT') {
      window.heldWrites++;
      window.fetch = original;
      return new Promise(resolve => { window.releaseWrite = () => resolve(original(input, init)); });
    }
    return original(input, init);
  };
  return true;
})()`);

// The standard fixture suppresses onboarding. This opt-in entry skips that
// suppression; only this fixture browser's localStorage is cleared.
await evaluate("localStorage.clear(); setTimeout(() => { location.search = '?onboarding=1'; }, 0); true");
await textVisible("What should your bots call you?");
await evaluate("document.documentElement.dataset.reducedMotion = 'true'; true");
await screenshot("setup-welcome");
await type("What should your bots call you?", "Onboarding fixture");
await click("Yes, I work at Chibitek");
await click("Continue");
await textVisible("Your Chibitek plans");
assert.equal((await config()).profile.name, "Onboarding fixture");
console.log("PASS welcome saves the name and asks about Chibitek");

// Chibitek staff see their company plans first and who to ask.
await textVisible("Not sure which you have? Ask Erick Grau (erick.grau@example.invalid).");
await click("Claude (Chibitek Team)");
await textVisible("Use Claude (Chibitek Team) as your main AI, with free AI on this Mac as a backup.");
await screenshot("setup-plans");
await click("Continue");
await poll(async () => (await config()).onboarding.setup?.picks, ["claude"], "picks saved");

// The fixture's Claude engine is installed and signed in: the screen tests it
// for real (a fresh health probe) before the green check and Continue.
await textVisible("Connect Claude");
await textVisible("Claude is connected and working.");
await screenshot("setup-connect-claude");
await click("Continue");
await poll(async () => (await config()).onboarding.setup?.steps?.["connect:claude"], "done", "connect saved as done");
console.log("PASS plan picks, one connect screen per plan, green only after the real test");

// Atomic Engine is optional and explained when its CLI is not installed.
await textVisible("Atomic Engine is still in early testing");
await screenshot("setup-atomic-engine");
await click("Skip for now");
await textVisible("Free AI that runs on your Mac");
await screenshot("setup-local-ai");
// Finish later on a first run: the wizard closes and comes back as a card.
await click("Finish later");
await poll(() => evaluate("Boolean(document.querySelector('[data-setup-screen]'))"), false, "Finish later closes");
await poll(async () => Boolean((await config()).onboarding.setup?.deferredAt), true, "deferred saved");
await evaluate("setTimeout(() => location.reload(), 0); true");
await textVisible("Finish setting up Atomic");
await screenshot("setup-card");
await click("Continue setup");
await poll(() => evaluate("document.querySelector('[data-setup-screen]')?.dataset.setupScreen"), "localAi", "resumes where it was left");
console.log("PASS Finish later saves the place, comes back as a card, and resumes there");

await click("Skip for now");
await textVisible("Connect your Google or Microsoft account");
await click("Skip for now");
await textVisible("Use a cloud computer later");
await click("Use a cloud computer later");
await textVisible("You're all set");
await textVisible("Verification fixture");
await screenshot("setup-all-set");
await click("Start using Atomic");
await poll(() => evaluate("document.querySelectorAll('[data-setup-screen]').length"), 0, "wizard closed");
await poll(async () => (await config()).onboarding.version, 2, "setup completion saved at version 2");
await textVisible("This is where you talk to your bots");
console.log("PASS skips, You're all set summary, completion and hand-over to the tour");

// Complete every live-interface step and verify its server record. A missing
// optional browser tab may skip itself, but every required anchor must work.
for (const step of TOUR_STEPS) {
  if ((await config()).onboarding.hintsSeen.includes(step.id)) continue;
  await poll(() => evaluate("Boolean(document.querySelector('[data-tour-card] button'))"), true, step.id);
  await screenshot(step.id);
  await click(step.id === "tour.done" ? "Finish" : "Next");
  await poll(async () => (await config()).onboarding.hintsSeen.includes(step.id), true, `saved ${step.id}`);
}
await poll(() => evaluate("document.querySelectorAll('[data-tour-card]').length"), 0, "tour closed");
await evaluate("setTimeout(() => location.reload(), 0); true");
// A reload starts with no selection, so it opens on the Chief of Staff.
await textVisible("Message Chibi");
assert.equal(await evaluate("document.querySelectorAll('.welcome-card, [data-tour-card]').length"), 0);
console.log("PASS full guided tour, saved progress, reload stays dismissed");

await openSettings();
await click("Replay app tour");
await textVisible("This is where you talk to your bots");
await holdConfigWrite();
await click("Next");
await poll(() => evaluate("window.heldWrites"), 1, "Next pending");
await click("Skip tour");
await poll(() => evaluate("document.querySelectorAll('[data-tour-card]').length"), 0, "Skip closes immediately");
await evaluate("window.releaseWrite(); true");
await poll(async () => (await config()).onboarding.hintsSeen.filter((id: string) => id.startsWith("tour.")).length, TOUR_STEPS.length, "Skip survives in-flight Next");
console.log("PASS Settings replay and Skip queued behind slow Next");

// Settings → Setup lists what was skipped and reopens the wizard on it.
await click("Onboarding fixture");
await click("Settings");
await click("Setup");
await textVisible("Continue setup: Free local AI");
await screenshot("setup-checklist");
await click("Continue setup: Free local AI");
await poll(() => evaluate("document.querySelector('[data-setup-screen]')?.dataset.setupScreen"), "localAi", "checklist opens that step");
await holdConfigWrite();
await click("Finish later");
await poll(() => evaluate("document.querySelectorAll('[data-setup-screen]').length"), 0, "slow save cannot trap the wizard");
await evaluate("window.releaseWrite(); true");
console.log("PASS Settings checklist Continue, and Finish later while the save is pending");

// An upgraded install can have only the legacy browser gate. Replay still
// works without a new welcome completion, and failures keep Settings open.
await evaluate("fetch('/api/config', {method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({onboarding:{completedAt:'', version:0}})}).then(r=>r.ok)");
await evaluate("setTimeout(() => location.reload(), 0); true");
// A reload starts with no selection, so it opens on the Chief of Staff.
await textVisible("Message Chibi");
await openSettings();
await evaluate(`(() => {
  const original = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (String(input) === '/api/config' && init?.method === 'PUT') {
      window.fetch = original;
      return Promise.resolve(new Response('{}', {status:503}));
    }
    return original(input, init);
  };
  return true;
})()`);
await click("Replay app tour");
await textVisible("Couldn't save your progress");
await click("Replay app tour");
await textVisible("This is where you talk to your bots");
await click("Skip tour");
await poll(async () => (await config()).onboarding.hintsSeen.filter((id: string) => id.startsWith("tour.")).length, TOUR_STEPS.length, "legacy replay saved");
console.log("PASS legacy-install replay and failed replay retry");
await screenshot("complete");
console.log(JSON.stringify({ ok: true, evidence, config: (await config()).onboarding }));
