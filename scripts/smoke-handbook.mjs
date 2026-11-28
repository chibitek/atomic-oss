// Atomic Engineering, 2026-10-29. Isolated renderer regression check.
// Run: node scripts/smoke-handbook.mjs OUTPUT_DIRECTORY
// Uses hidden Electron windows and a disposable profile, never the live app.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';

const output = resolve(process.argv[2] || '.omb-scratch/handbook-smoke');
mkdirSync(output, { recursive: true });
const scratch = mkdtempSync(join(tmpdir(), 'atomic-handbook-smoke-'));
const entry = `import React, {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AutoCorrectCard} from './src/components/DictationSettings.tsx';
import {HandbookDialog} from './src/components/HandbookDialog.tsx';
import {ClipboardSettings} from './src/components/ClipboardSettings.tsx';
window.ogb={clipboardSettings:{get:async()=>({paused:true,retentionDays:30,maxBytes:67108864,excludedApps:[],syncEnabled:false,botAccess:false}),save:async next=>{window.clipboardSaved=next;return next;}}};

function Fixture() {
 const [settings,setSettings] = useState({vocabulary:[],autoCorrect:true,useSubscriptions:false});
 const [open,setOpen] = useState(false);
 window.refreshWords=()=>setSettings(s=>({...s,vocabulary:[...s.vocabulary]}));
 window.savedWords=()=>settings.vocabulary;
 return <><button id="open" onClick={()=>setOpen(true)}>Handbook</button>
 <AutoCorrectCard state={{settings}} change={async patch=>{
 if(window.failSave)return false;
 setSettings(s=>({...s,...patch}));return true;
 }}/><div id="clipboard-fixture"><ClipboardSettings/></div><HandbookDialog open={open} onClose={()=>setOpen(false)}/></>;
}
createRoot(document.getElementById('root')).render(<Fixture/>);`;
const bundled = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'jsx' }, bundle: true, write: false,
  platform: 'browser', format: 'esm', jsx: 'automatic', alias: { '@': resolve('src') },
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}', '__APP_VERSION__': '"test"' }, loader: { '.svg': 'dataurl', '.png': 'dataurl' } });
const css = readdirSync('dist/assets').filter(name => name.endsWith('.css')).map(name => readFileSync(join('dist/assets',name),'utf8')).join('\n');
const server = createServer((req,res) => {
  if (req.url === '/handbook-fixture') {res.setHeader('Content-Type','text/html');res.end('<html><body><div id="root"></div><link rel="stylesheet" href="/style.css"><script type="module" src="/fixture.js"></script></body></html>');}
  else if (req.url === '/fixture.js') {res.setHeader('Content-Type','text/javascript');res.end(bundled.outputFiles[0].text);}
  else if (req.url === '/style.css') {res.setHeader('Content-Type','text/css');res.end(css);}
  else if (req.url === '/handbook/atomic-handbook.html') {res.setHeader('Content-Type','text/html');res.end(readFileSync('public/handbook/atomic-handbook.html'));}
  else {res.statusCode=404;res.end();}
});
await new Promise(done => server.listen(0,'127.0.0.1',done));
const port = server.address().port;
const electron = createRequire(import.meta.url)('electron');
const runner = join(scratch, 'runner.cjs');
writeFileSync(runner, `
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'); const assert=require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(join(scratch, 'profile'))});
app.whenReady().then(async()=>{
 console.log('Renderer fixture ready');
 const win=new BrowserWindow({show:false,width:1200,height:900,webPreferences:{contextIsolation:true,sandbox:true}});
 win.webContents.on("console-message", (_e, details)=>console.log("renderer:",_e.message ?? details));
 const run=async s=>{try{return await win.webContents.executeJavaScript(s);}catch(e){console.error("Failed expression:",s);throw e;}};
 const until=async s=>{for(let i=0;i<200;i++){if(await run(s))return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+s);};
 try {
 console.log('Loading renderer fixture');
 await win.loadURL('http://127.0.0.1:${port}/handbook-fixture');
 await until('!!document.querySelector("#dictation-words")');
 await run('(()=>{const e=document.querySelector("#dictation-words");e.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,"Chibitek\\\\nMochii");e.dispatchEvent(new Event("input",{bubbles:true}));})()');
 await until('document.querySelector("#dictation-words").value==="Chibitek\\\\nMochii"');
 for(let i=0;i<3;i++){await run('window.refreshWords()');await new Promise(r=>setTimeout(r,50));}
 assert.equal(await run('document.querySelector("#dictation-words").value'),'Chibitek\\nMochii');
 await run('window.failSave=true;document.querySelector("#dictation-words").dispatchEvent(new FocusEvent("focusout",{bubbles:true}))');
 await new Promise(r=>setTimeout(r,50));await run('window.refreshWords()');
 assert.equal(await run('document.querySelector("#dictation-words").value'),'Chibitek\\nMochii');
 await run('window.failSave=false;document.querySelector("#dictation-words").focus();document.querySelector("#dictation-words").dispatchEvent(new FocusEvent("focusout",{bubbles:true}))');
 await until('window.savedWords().length===2');
 await until('!!document.querySelector("#clipboard-fixture form")');
 await run('document.querySelector("#clipboard-fixture form").dispatchEvent(new Event("submit",{bubbles:true,cancelable:true}))');
 await until('!!window.clipboardSaved');
 assert.equal(await run('window.clipboardSaved.retentionDays'),30);
 await run('document.querySelector("#open").click()');
 await until('!!document.querySelector("iframe")?.contentDocument?.querySelector("h1")');
 assert.equal(await run('document.querySelector("dialog").open'),true);
 assert.equal(await run('document.querySelector("iframe").contentDocument.querySelector("h1").textContent'),'Your guide to Atomic,on every supported platform.');
 for(const [name,width,height] of [['desktop',1200,900],['mobile',390,844]]){
 win.setSize(width,height);await new Promise(r=>setTimeout(r,150));
 assert.equal(await run('(()=>{const d=document.querySelector("iframe").contentDocument;return d.documentElement.scrollWidth<=d.documentElement.clientWidth+1})()'),true);
 fs.writeFileSync(${JSON.stringify(output)}+'/handbook-'+name+'.png',(await win.webContents.capturePage()).toPNG());
 }
 await run('document.querySelector("dialog button").click()');await until('!document.querySelector("dialog")');
 fs.writeFileSync(${JSON.stringify(output)}+'/renderer-check.json',JSON.stringify({passed:true,checks:['draft survives refresh','failed save retains draft','blur saves vocabulary','handbook dialog opens and closes','bundled content loads','desktop and narrow layouts fit']},null,2));
 console.log('Handbook and dictation renderer checks passed');app.exit(0);
 }catch(e){console.error(e);app.exit(1);}
});`);
try {
  const env = { ...process.env, HOME: scratch, USERPROFILE: scratch }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((done, reject) => {
    const child = spawn(electron, [runner], { env, stdio: 'inherit' });
    const watchdog = setTimeout(() => child.kill(), 60_000);
    child.on('error', reject); child.on('exit', code => { clearTimeout(watchdog); done(code); });
  });
  if (code !== 0) process.exitCode = 1;
} finally { server.closeAllConnections(); await new Promise(done => server.close(done)); rmSync(scratch, { recursive: true, force: true }); }
