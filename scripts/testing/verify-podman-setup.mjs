// verify-podman-setup.mjs · macOS Engineering · 2026-11-18
// Isolated GUI regression: real setup component, synthetic HTTP responses.
// Run: node scripts/testing/verify-podman-setup.mjs
// Never installs software or starts a real VM; uses a disposable Electron profile.
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { build } from "esbuild";

const scratch = mkdtempSync(join(tmpdir(), "atomic-podman-gui-test-"));
const entry = `import React from 'react';
import {createRoot} from 'react-dom/client';
import {ComputersStep} from './src/components/setup/steps/ComputersStep.tsx';
window.readyCount=0;
createRoot(document.getElementById('root')).render(<React.StrictMode><ComputersStep localOnly onReady={()=>window.readyCount++}/></React.StrictMode>);`;
const bundled = await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: "jsx" }, bundle: true, write: false,
  platform: "browser", format: "esm", jsx: "automatic", alias: { "@": resolve("src") },
  define: { "process.env.NODE_ENV": '"development"', "import.meta.env": "{}", "__APP_VERSION__": '"test"' },
  loader: { ".svg": "dataurl", ".png": "dataurl" } });
let installed = false, running = false, downloadAttempts = 0, startAttempts = 0;
const jobs = new Map();
const server = createServer(async (req, res) => {
  const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.url === "/") { res.end('<div id="root"></div><script type="module" src="/fixture.js"></script>'); return; }
  if (req.url === "/fixture.js") { res.setHeader("content-type", "text/javascript"); res.end(bundled.outputFiles[0].text); return; }
  if (req.url === "/api/setup/machine") { json({ platform: "darwin", arch: "x64", podman: { installed, running } }); return; }
  if (req.url === "/fixture/install") { installed = true; json({}); return; }
  if (req.url === "/api/setup/jobs" && req.method === "POST") {
    let text = ""; for await (const chunk of req) text += chunk;
    const { kind } = JSON.parse(text);
    // Exercise both an HTTP admission error and a failed asynchronous job.
    if (kind === "podman-download" && ++downloadAttempts === 1) { json({ error: "Sample connection failure" }, 503); return; }
    const failed = kind === "podman-machine" && ++startAttempts === 1;
    const job = { id: String(jobs.size + 1), kind, state: failed ? "failed" : "succeeded", reason: failed ? "install" : undefined };
    if (kind === "podman-machine" && !failed) running = true;
    jobs.set(job.id, job);
    json({ job: { ...job, state: "running", phase: "starting" } }, 202); return;
  }
  const id = req.url?.match(/^\/api\/setup\/jobs\/(\d+)$/)?.[1];
  if (id) { json({ job: jobs.get(id) }); return; }
  json({}, 404);
});
await new Promise(done => server.listen(0, "127.0.0.1", done));
const url = `http://127.0.0.1:${server.address().port}`;
const runner = join(scratch, "runner.cjs");
writeFileSync(runner, `
const {app,BrowserWindow}=require('electron');
const assert=require('node:assert/strict');
app.setPath('userData', ${JSON.stringify(join(scratch, "profile"))});
app.whenReady().then(async()=>{
 const win=new BrowserWindow({show:false,webPreferences:{contextIsolation:true,sandbox:true}});
 const run=s=>win.webContents.executeJavaScript(s);
 const until=async s=>{for(let i=0;i<200;i++){if(await run(s))return;await new Promise(r=>setTimeout(r,50));}throw Error('Timed out: '+s);};
 const has=text=>'document.body.innerText.includes('+JSON.stringify(text)+')';
 const click=async text=>{
   const query='[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==='+JSON.stringify(text)+')';
   await until('!!('+query+')'); await run('('+query+').click()');
 };
 try {
   await win.loadURL(${JSON.stringify(url)});
   await until(has('Download Podman'));
   assert.equal(await run(has('Use a cloud computer later')),false);
   await click('Download Podman'); await until(has('Could not start the download'));
   await click('Try again'); await until(has("I've installed it"));
   await click('Open the installer again');
   await until('!!document.querySelector("[role=progressbar]")');
   await until(has("I've installed it"));
   await run('fetch("/fixture/install")'); await click("I've installed it");
   await until(has('Create the computer')); await click('Create the computer');
   await until('!!document.querySelector("[role=alert]")'); await click('Try again');
   await until('window.readyCount>0');
   assert.equal(await run('/brew install|podman machine|Terminal/.test(document.body.innerText)'),false);
   assert.equal(await run('document.querySelector("[data-podman]").dataset.podman'),'running');
   await new Promise(done=>{win.webContents.once("did-finish-load",done);win.reload();}); await until('window.readyCount>0');
   console.log('PASS: 8 GUI checks (Intel setup, direct Settings flow, download error/retry, installer reopen, installation check, start error/retry, no Terminal, ready after reload)');
   app.exit(0);
 } catch(error) { console.error(error); app.exit(1); }
});`);
try {
  const env = { ...process.env, HOME: scratch, USERPROFILE: scratch }; delete env.ELECTRON_RUN_AS_NODE;
  const code = await new Promise((done, reject) => {
    const child = spawn(createRequire(import.meta.url)("electron"), [runner], { env, stdio: "inherit" });
    const watchdog = setTimeout(() => child.kill(), 60_000);
    child.on("error", reject);
    child.on("exit", code => { clearTimeout(watchdog); done(code); });
  });
  if (code !== 0) process.exitCode = 1;
} finally {
  server.closeAllConnections(); await new Promise(done => server.close(done));
  rmSync(scratch, { recursive: true, force: true });
}
