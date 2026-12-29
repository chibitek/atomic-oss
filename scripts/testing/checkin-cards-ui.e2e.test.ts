// Name: Check-in card UI regression. Author: Atomic Engineering. Date: 2026-10-21.
// Run: OMB_UI_E2E=1 pnpm exec vitest run scripts/testing/checkin-cards-ui.e2e.test.ts
// Uses the isolated renderer fixture, never the installed app.
import { spawn, type ChildProcess } from "node:child_process";
import { afterAll, expect, it } from "vitest";
import { runControlOmb } from "../control-omb.ts";
import { waitForExit } from "../../server/testing/cleanup.ts";

let child: ChildProcess | undefined;
afterAll(() => waitForExit(child, { signal: "SIGINT", graceMs: 30_000 }));
(process.env.OMB_UI_E2E === "1" ? it : it.skip)("check-in cards reveal, dismiss, and open structured targets", async () => {
  let output = "";
  child = spawn(process.execPath, ["--experimental-strip-types", "scripts/control-omb.ts", "ui", "launch"], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", chunk => { output += chunk; });
  let fixture: { ui: string };
  await expect.poll(() => {
    try { fixture = JSON.parse(output); return Boolean(fixture.ui); } catch { return false; }
  }, { timeout: 120_000 }).toBe(true);
  const evaluate = async (js: string) => ((await runControlOmb(["ui", "eval", "--ui", fixture.ui, "--js", js])) as any).result;
  await evaluate(`(async () => {
    const { default: React } = await import('/node_modules/.vite/deps/react.js');
    const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
    const { BotEditorStore } = await import('/src/state/store.tsx');
    const { CheckInCard } = await import('/src/components/CheckInCard.tsx');
    const host = document.createElement('div'); host.id = 'checkin-test';
    host.style = 'position:fixed;inset:0;overflow:auto;padding:24px;background:white;z-index:999999';
    document.body.append(host);
    ReactDOM.createRoot(host).render(React.createElement(BotEditorStore, {value:{state:{bots:[]},dispatch:()=>{}}}, React.createElement(CheckInCard, {
      data: { headline:'4 things need you', items:Array.from({length:4}, (_,i) => ({id:String(i),sentence:'Report '+i+' is ready to read; no action needed.',target:{botId:'sample',threadId:'thread-'+i,title:'Report '+i}})) },
      onOpen: target => { window.checkInOpened = target; }
    })));
  })()`);
  await expect.poll(() => evaluate('document.querySelectorAll("#checkin-test article").length')).toBe(3);
  expect(await evaluate('[...document.querySelectorAll("#checkin-test button")].every(b=>b.getBoundingClientRect().height>=44)')).toBe(true);
  await evaluate('document.querySelector(\'#checkin-test button[aria-label="Open Report 0"]\').click()');
  expect(await evaluate('window.checkInOpened')).toMatchObject({ botId: "sample", threadId: "thread-0" });
  await evaluate('[...document.querySelectorAll("#checkin-test button")].find(b=>b.textContent.startsWith("Show more")).click()');
  await expect.poll(() => evaluate('document.querySelectorAll("#checkin-test article").length')).toBe(4);
  await evaluate('document.querySelector(\'#checkin-test button[aria-label^="Dismiss"]\').click()');
  await expect.poll(() => evaluate('document.querySelectorAll("#checkin-test article").length')).toBe(3);
  expect(await evaluate('document.querySelector("#checkin-test").textContent')).not.toContain("Report 0 is ready");
  await evaluate(`(async () => {
    document.querySelector('#checkin-test').remove();
    const { default: React } = await import('/node_modules/.vite/deps/react.js');
    const { default: ReactDOM } = await import('/node_modules/.vite/deps/react-dom_client.js');
    const { SidebarAttentionPanel } = await import('/src/components/SidebarAttentionPanel.tsx');
    const host = document.createElement('div'); host.id = 'ready-test';
    host.style = 'position:fixed;inset:0;overflow:auto;padding:24px;width:390px;background:var(--color-surface,#fff);z-index:999999';
    document.body.append(host);
    ReactDOM.createRoot(host).render(React.createElement(SidebarAttentionPanel, {
      density:'comfortable', onUnpin:()=>{}, onJump:entry=>{window.readyOpened=entry.task.threadId},
      // Recent items: the 30-day rule (shared/ready-queue.ts) folds older
      // approvals into one Older items row and hides older finished results.
      entries:[
        {botId:'sample',botName:'Sample Researcher',task:{threadId:'decision',title:'Choose the report outline',activity:'waiting-on-you',createdAt:Date.now(),updatedAt:Date.now()}},
        {botId:'sample',botName:'Sample Engineer',task:{threadId:'result',title:'Review the completed accessibility checks',readyResult:{id:'result-1',at:Date.now()},createdAt:Date.now(),updatedAt:Date.now()}},
        {botId:'sample',botName:'Sample Reviewer',task:{threadId:'working',title:'Checking the next change',busy:true,createdAt:Date.now(),updatedAt:Date.now()}}
      ]
    }));
  })()`);
  await expect.poll(() => evaluate('document.querySelectorAll("#ready-test button").length')).toBe(4);
  expect(await evaluate('[...document.querySelectorAll("#ready-test button")].slice(1).every(b=>b.getBoundingClientRect().height>=44)')).toBe(true);
  await runControlOmb(['ui','screenshot','--ui',fixture.ui,'--out',process.env.ATOMIC_READY_SCREENSHOT ?? '/tmp/atomic-ready-queue-mac.png']);
  await evaluate('document.querySelectorAll("#ready-test button")[1].click()');
  expect(await evaluate('window.readyOpened')).toBe('decision');

}, 180_000);
