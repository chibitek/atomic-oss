// verify-emoji-picker.mjs | Atomic Engineering | 2026-10-26
// Verify reactions in an isolated renderer and disposable server.
// Run: node --experimental-strip-types scripts/verify-emoji-picker.mjs
// Real emoji controls, isolated renderer and disposable fixture.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { launchVerificationServer } from "./control-omb.ts";
import { mountPreview } from "./testing/preview-fixture.ts";
import { ensureUiBrowser, sessionEnv } from "./testing/control-omb-ui.ts";
import { closeBrowserSession } from "../server/browser-engine.ts";
const fixture = await launchVerificationServer();
const sockets = mkdtempSync("/tmp/aa-");
let preview, browser;
try {
  preview = await mountPreview(fixture, { entry: "/src/testing/emoji-picker.tsx", route: "/__emoji.html", title: "Emoji verification", logLevel: "error" });
  const { binary, chrome } = await ensureUiBrowser(process.env, line => console.error(line));
  const env = sessionEnv({ home: fixture.info.dataDir, session: "emoji", chrome });
  env.AGENT_BROWSER_SOCKET_DIR = sockets; browser = { binary, env };
  const command = async args => {
    const { stdout } = await promisify(execFile)(binary, [...args, "--json"], { env, timeout: 30_000 });
    const result = JSON.parse(stdout); assert.equal(result.success, true); return result.data;
  };
  const evaluate = async source => (await command(["eval", source])).result;
  const wait = async source => {
    const end = Date.now() + 30_000;
    while (!await evaluate(source)) { if (Date.now() > end) throw new Error("Avatar UI verification timed out."); await new Promise(resolve => setTimeout(resolve, 100)); }
  };
  await command(["open", preview.previewUrl]);
  await wait(`!!document.querySelector('button[aria-label="Thumbs up"]')`);
  await evaluate(`document.querySelector('button[aria-label="Thumbs up"]').click()`);
  assert.equal(await evaluate(`document.querySelector('output').textContent`), "👍");
  await evaluate(`document.querySelector('output').textContent=''`);
  await evaluate(`document.querySelector('button[aria-label="Thumbs up"]').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true,button:0}))`);
  await wait(`!!document.querySelector('dialog[aria-label="Choose skin tone"][open]')`);
  await evaluate(`document.querySelector('button[aria-label="Thumbs up"]').dispatchEvent(new PointerEvent('pointerup',{bubbles:true})); document.querySelector('button[aria-label="Thumbs up"]').click()`);
  assert.equal(await evaluate(`document.querySelector('output').textContent`), "");
  await command(["screenshot", "/tmp/atomic-emoji-skin-tones.png"]);
  await evaluate(`document.querySelector('button[aria-label="thumbs up: medium skin tone"]').click()`);
  await wait(`document.querySelector('output').textContent==='👍🏽'`);
  await evaluate(`[...document.querySelectorAll('button')].find(b=>b.textContent==='All emojis').click()`);
  await wait(`!!document.querySelector('dialog[open] input')`);
  await command(["fill", "input", "family: man, woman, girl, boy"]);
  await wait(`!!document.querySelector('button[aria-label="family: man, woman, girl, boy"]')`);
  await evaluate(`document.querySelector('button[aria-label="family: man, woman, girl, boy"]').click()`);
  assert.equal(await evaluate(`document.querySelector('output').textContent`), "👨‍👩‍👧‍👦");
  await evaluate(`document.querySelector('button[aria-label="Thumbs up"]').focus()`);
  await command(["press", "ArrowDown"]);
  await wait(`!!document.querySelector('dialog[aria-label="Choose skin tone"][open]')`);
  await command(["press", "Escape"]);
  await wait(`!document.querySelector('dialog[open]')`);
  assert.equal(await evaluate(`document.activeElement.getAttribute('aria-label')`), "Thumbs up");
  const fixtureApi = async (path, body) => {
    const response = await fetch(`${fixture.info.url}${path}`, { method: body ? "POST" : "GET", headers: {"Content-Type":"application/json"}, ...(body ? {body:JSON.stringify(body)} : {}) });
    assert.ok(response.ok, `${path}: ${response.status}`); return response.json();
  };
  const { bot } = await fixtureApi("/api/bots", {name:"Emoji verification"});
  const { message: own } = await fixtureApi(`/api/bots/${bot.id}/messages`, {text:"Verify a persistent reaction"});
  // Your own lines keep the reactions they already carry, but never offer the
  // quick bar: reacting to yourself is not a feature.
  await fixtureApi(`/api/threads/${bot.threadId}/messages/${own.id}/reactions`, {emoji:"👀"});
  await command(["open", `${preview.previewUrl}?threadId=${bot.threadId}&role=user`]);
  await wait(`!!document.querySelector('[aria-label="Message reactions"] button[aria-pressed="true"]')`);
  assert.equal(await evaluate(`!!document.querySelector('[aria-label="React to message"]')`), false);
  await evaluate(`document.querySelector('[aria-label="Message reactions"] button').click()`);
  await wait(`!document.querySelector('main').textContent`);
  await command(["open", `${preview.previewUrl}?threadId=${bot.threadId}&role=bot`]);
  await wait(`!!document.querySelector('button[aria-label="Add thumbs up reaction"]')`);
  await evaluate(`document.querySelector('button[aria-label="Add thumbs up reaction"]').click()`);
  await wait(`!!document.querySelector('[aria-label="Message reactions"] button[aria-pressed="true"]')`);
  await command(["reload"]);
  await wait(`!!document.querySelector('[aria-label="Message reactions"] button[aria-pressed="true"]')`);
  await evaluate(`document.querySelector('[aria-label="Message reactions"] button').click()`);
  await wait(`!document.querySelector('[aria-label="Message reactions"]')`);
  console.log(JSON.stringify({ok:true,checks:["quick tap", "hold opens tones without premature reaction", "tone selection", "full family sequence", "keyboard and focus restoration", "own message: existing reactions stay, no add bar", "real reaction API add/reload/remove"]}));
} finally {
  if (browser) await closeBrowserSession(browser.binary, browser.env);
  await preview?.close(); await fixture.close(); rmSync(sockets, { recursive: true, force: true });
}
