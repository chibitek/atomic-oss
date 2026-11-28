// Atomic Engineering, 2026-10-29. Run: node scripts/smoke-clipboard.mjs OUTPUT_DIRECTORY
// Real palette in a hidden disposable Electron window. No system clipboard access.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
const output = resolve(process.argv[2] || '.omb-scratch/clipboard-smoke');
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'atomic-clipboard-smoke-'));
const page = join(scratch, 'palette.html');
const bridge = `window.testClips=Array.from({length:12},(_,i)=>({id:String(i),text:'Sample clip '+i+'\\nSecond line <b>plain text</b>',source:'Example App',usedAt:Date.now()-i*1000,pinned:false}));
const api={settings:async()=>({paused:true,retentionDays:30,maxBytes:67108864,excludedApps:[]}),
list:query=>new Promise(r=>setTimeout(()=>r(window.testClips.filter(c=>c.text.includes(query))),query==='slow'?100:1)),
analyze:async(id,action)=>{window.analysisCalls=(window.analysisCalls||[]).concat(action);if(action!=='local'){await new Promise(r=>setTimeout(r,80));return {text:'<b>Summary</b>',source:'apple-intelligence'}}return {local:{wordCount:8,sentenceCount:2,keyPhrases:['project review'],repeatedPhrases:[],entities:[],namedEntitiesAvailable:true}}},copyAnalysis:async text=>{window.copiedResult=text},paste:async id=>{window.pasted=id},pin:async()=>{},remove:async()=>{},close:()=>{},saveSettings:async()=>{},clear:async()=>{},onOpened:()=>{},openSettings:()=>{window.settingsOpened=true}};`;
writeFileSync(page, readFileSync(new URL('../electron/clipboard-palette.html', import.meta.url), 'utf8').replace('const api = window.atomicClipboard;', bridge));
const runner = join(scratch, 'runner.cjs');
writeFileSync(runner, `
const {app,BrowserWindow,session}=require('electron');const assert=require('node:assert/strict');const fs=require('node:fs');
app.setPath('userData',${JSON.stringify(join(scratch, 'profile'))});
app.whenReady().then(async()=>{
 session.defaultSession.webRequest.onBeforeRequest((r,done)=>done({cancel:!r.url.startsWith('file:')&&!r.url.startsWith('data:')}));
 const win=new BrowserWindow({show:false,width:560,height:640,webPreferences:{sandbox:true,contextIsolation:true}});
 const run=s=>win.webContents.executeJavaScript(s);
 const until=async s=>{for(let i=0;i<100;i++){if(await run(s))return;await new Promise(r=>setTimeout(r,20));}throw Error(s);};
 try{
 await win.loadFile(${JSON.stringify(page)});await until('document.querySelectorAll("[role=option]").length===8');
 assert.equal(await run('document.querySelector("#preview-text").textContent.includes("<b>plain text</b>")'),true);
 assert.equal(await run('document.querySelector("#preview-text b")'),null);
 await run('document.querySelector("#search").focus();document.dispatchEvent(new KeyboardEvent("keydown",{key:"ArrowDown",bubbles:true}))');
 assert.equal(await run('document.querySelector("#search").getAttribute("aria-activedescendant")'),'clip-1');
 assert.equal(await run('window.pasted'),undefined);
 await run('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))');assert.equal(await run('window.pasted'),'1');
 await run('document.querySelector("#more").click()');assert.equal(await run('document.querySelectorAll("[role=option]").length'),12);
 await run('(()=>{const s=document.querySelector("#search");s.value="slow";s.dispatchEvent(new Event("input"));s.value="Sample clip 10";s.dispatchEvent(new Event("input"));})()');
 await new Promise(r=>setTimeout(r,180));assert.equal(await run('document.querySelectorAll("[role=option]").length'),1);
 assert.equal(await run('document.querySelector("#preview-text").textContent.startsWith("Sample clip 10")'),true);
 await until('document.querySelector("#local-analysis").textContent.includes("8 words")');
 assert.equal(await run('window.analysisCalls.every(x=>x==="local")'),true);
 assert.equal(await run('document.querySelector("#run-action").disabled'),true);
 await run('document.querySelector("#analysis").open=true;document.querySelector("#use-model").click();document.querySelector("#text-action").value="summary";document.querySelector("#run-action").click()');
 await until('!document.querySelector("#copy-result").disabled');
 assert.equal(await run('document.querySelector("#analysis-result b")'),null);
 await run('document.querySelector("#copy-result").click()');assert.equal(await run('window.copiedResult'),'<b>Summary</b>');
 assert.equal(await run('window.testClips[10].text.startsWith("Sample clip 10")'),true);
 await run('document.querySelector("#run-action").click();const s=document.querySelector("#search");s.value="Sample clip 11";s.dispatchEvent(new Event("input"))');
 await new Promise(r=>setTimeout(r,150));
 assert.equal(await run('document.querySelector("#analysis-result").textContent'),'');
 assert.equal(await run('document.querySelector("#use-model").checked'),false);
 await run('document.querySelector("#open-settings").click()');assert.equal(await run('window.settingsOpened'),true);
 fs.writeFileSync(${JSON.stringify(join(output, 'clipboard-picker.png'))},(await win.webContents.capturePage()).toPNG());
 fs.writeFileSync(${JSON.stringify(join(output, 'clipboard-check.json'))},JSON.stringify({passed:true,checks:['compact list','plain text preview','arrow selection','Enter paste','show all','latest search wins','Settings opens main popup','local analysis by default','explicit model selection','model output rendered as text','original preserved','stale model response ignored']},null,2));
 console.log('Clipboard palette: 13 renderer checks passed');app.exit(0);
 }catch(e){console.error(e);app.exit(1);}
});`);
try {
 const env = { ...process.env, HOME: scratch, USERPROFILE: scratch }; delete env.ELECTRON_RUN_AS_NODE;
 const result = await new Promise((done, reject) => {
   const child = spawn(createRequire(import.meta.url)('electron'), [runner], {env,stdio:'inherit'});
   const timeout = setTimeout(()=>child.kill(),45_000);
   child.on('error',reject);child.on('exit',code=>{clearTimeout(timeout);done(code)});
 });
 if (result !== 0) process.exitCode=1;
} finally {rmSync(scratch,{recursive:true,force:true});}
