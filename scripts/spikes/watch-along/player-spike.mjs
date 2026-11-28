// M0 spike driver (docs/chibitek/watch-along/m0-spike.md, items a and b).
// Measurement only: it never changes the app bundle and never ships.
//
// Runs a COPY of a signed Atomic.app as a second, isolated instance (its own
// --user-data-dir and OMB_DATA_DIR), opens the Node inspector on its main
// process, and inside the real signed app:
//   a) embeds the YouTube IFrame player (youtube-nocookie) into Atomic's own
//      renderer page (http://127.0.0.1:<port>), records onReady,
//      onStateChange and onError, and checks the player frame for error 153;
//      a second embed with referrerpolicy=no-referrer is the control that
//      should show error 153;
//   b) grabs the player rectangle with webContents.capturePage and checks the
//      pixels are a real, changing video frame.
// Then it kills the isolated instance (SIGKILL, so nothing installs on quit).
//
//   node scripts/spikes/watch-along/player-spike.mjs /path/to/Atomic.app <outDir> [videoId]
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const [appPath, outDir, videoId = "aircAruvnKk"] = process.argv.slice(2);
if (!appPath || !outDir) {
  console.error("usage: player-spike.mjs /path/to/Atomic.app <outDir> [videoId]");
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const INSPECT_PORT = 9339;
const userDataDir = path.join(outDir, "user-data");
const dataDir = path.join(outDir, "omb-data");
const binary = path.join(appPath, "Contents", "MacOS", path.basename(appPath, ".app"));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const launchedAt = Date.now();
const child = spawn(binary, [`--user-data-dir=${userDataDir}`, `--inspect=127.0.0.1:${INSPECT_PORT}`], {
  env: { ...process.env, OMB_DATA_DIR: dataDir },
  stdio: ["ignore", "pipe", "pipe"],
  detached: true,
});
let log = "";
child.stdout.on("data", (chunk) => (log += chunk));
child.stderr.on("data", (chunk) => (log += chunk));

function killAll() {
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  try { child.kill("SIGKILL"); } catch {}
}
process.on("exit", killAll);

async function inspectorUrl() {
  for (let i = 0; i < 120; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${INSPECT_PORT}/json/list`)).json();
      if (list[0]?.webSocketDebuggerUrl) return list[0].webSocketDebuggerUrl;
    } catch {}
    await sleep(250);
  }
  throw new Error("inspector did not open");
}

function connect(url) {
  const ws = new WebSocket(url);
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message);
      pending.delete(message.id);
    }
  };
  const ready = new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  const send = (method, params) => new Promise((resolve) => { const n = ++id; pending.set(n, resolve); ws.send(JSON.stringify({ id: n, method, params })); });
  return { ready, send, close: () => ws.close() };
}

// Runs in Atomic's main process.
const MAIN_SPIKE = String.raw`(async () => {
  const req = process.getBuiltinModule("module").createRequire(process.resourcesPath + "/");
  const fs = process.getBuiltinModule("fs");
  const OUT_DIR = ${JSON.stringify(outDir)};
  const { BrowserWindow } = req("electron");
  const out = { electron: process.versions.electron, chrome: process.versions.chrome, packaged: req("electron").app.isPackaged, steps: [] };
  const t0 = Date.now();
  const mark = (step, extra = {}) => out.steps.push({ step, ms: Date.now() - t0, ...extra });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let win = null;
  for (let i = 0; i < 240 && !win; i++) {
    win = BrowserWindow.getAllWindows().find((w) => /^http:\/\/127\.0\.0\.1:\d+\//.test(w.webContents.getURL()) && !w.webContents.isLoading()) ?? null;
    if (!win) await sleep(250);
  }
  if (!win) return JSON.stringify({ ...out, error: "no renderer window on 127.0.0.1", windows: BrowserWindow.getAllWindows().map((w) => w.webContents.getURL().slice(0, 80)) });
  out.rendererUrl = new URL(win.webContents.getURL()).origin;
  win.setSize(1280, 900); win.show(); win.focus();
  mark("renderer-ready");
  const injected = await win.webContents.executeJavaScript(${"`"}(() => new Promise((resolve) => {
    const s = window.__waSpike = { events: [], t0: performance.now() };
    const log = (type, data) => s.events.push({ type, data, ms: Math.round(performance.now() - s.t0) });
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;left:24px;top:24px;width:640px;height:360px;z-index:2147483647;background:#000";
    host.innerHTML = '<div id="wa-spike-player"></div>';
    const control = document.createElement("iframe");
    control.id = "wa-spike-control";
    control.referrerPolicy = "no-referrer";
    control.src = "https://www.youtube-nocookie.com/embed/VIDEO_ID?autoplay=0";
    control.style.cssText = "position:fixed;left:690px;top:24px;width:480px;height:270px;z-index:2147483647;border:0";
    document.body.append(host, control);
    window.onYouTubeIframeAPIReady = () => {
      log("api-ready");
      s.player = new YT.Player("wa-spike-player", {
        host: "https://www.youtube-nocookie.com", width: 640, height: 360, videoId: "VIDEO_ID",
        playerVars: { autoplay: 1, mute: 1, playsinline: 1, origin: location.origin },
        events: {
          onReady: () => { log("ready"); s.player.playVideo(); },
          onStateChange: (e) => log("state", e.data),
          onError: (e) => log("error", e.data),
          onPlaybackRateChange: (e) => log("rate", e.data),
        },
      });
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.onerror = () => log("api-load-failed");
    document.head.append(tag);
    resolve({ referrerPolicy: document.referrerPolicy || "(default)", origin: location.origin });
  }))()${"`"}.replaceAll("VIDEO_ID", ${JSON.stringify(videoId)}));
  out.page = injected;
  mark("injected");
  // Wait for playing (state 1) or an error.
  let playingAt = null;
  for (let i = 0; i < 120; i++) {
    const ev = await win.webContents.executeJavaScript("JSON.parse(JSON.stringify(window.__waSpike.events))");
    if (ev.some((e) => e.type === "error")) break;
    if (ev.some((e) => e.type === "state" && e.data === 1)) { playingAt = Date.now() - t0; break; }
    await sleep(250);
  }
  mark("waited-for-playing", { playingAt });
  await sleep(3000);
  const probe = await win.webContents.executeJavaScript("(() => { const p = window.__waSpike.player; return { t: p?.getCurrentTime?.(), rate: p?.getPlaybackRate?.(), dur: p?.getDuration?.(), rates: p?.getAvailablePlaybackRates?.() }; })()");
  out.playerProbe = probe;
  // 2x check
  await win.webContents.executeJavaScript("(window.__waSpike.player?.setPlaybackRate?.(2), true)");
  await sleep(2000);
  out.playerProbe2x = await win.webContents.executeJavaScript("({ t: window.__waSpike.player?.getCurrentTime?.(), rate: window.__waSpike.player?.getPlaybackRate?.() })");
  await win.webContents.executeJavaScript("(window.__waSpike.player?.setPlaybackRate?.(1), true)");
  // Frames: text inside each YouTube frame, read from the main process.
  out.frames = [];
  for (const f of win.webContents.mainFrame.framesInSubtree) {
    if (!/youtube/.test(f.origin)) continue;
    let text = "";
    try { text = await f.executeJavaScript("(document.body && document.body.innerText || '').slice(0, 300)"); } catch (e) { text = "(unreadable: " + e.message + ")"; }
    let referrer = "";
    try { referrer = await f.executeJavaScript("document.referrer"); } catch {}
    out.frames.push({ origin: f.origin, url: f.url.split("?")[0], referrer, has153: /\b153\b/.test(text), configError: /configuration error|Error 153/i.test(text), text: text.replace(/\s+/g, " ").slice(0, 160) });
  }
  // Frame grab of the player rect, three times, one second apart.
  const rect = await win.webContents.executeJavaScript("(() => { const r = document.getElementById('wa-spike-player').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; })()");
  out.rect = rect;
  out.grabs = [];
  let prev = null;
  for (let i = 0; i < 3; i++) {
    const g0 = performance.now();
    const img = await win.webContents.capturePage(rect);
    const ms = performance.now() - g0;
    const size = img.getSize();
    const bmp = img.toBitmap();
    let sum = 0, sumSq = 0, n = 0, diff = 0;
    for (let p = 0; p < bmp.length; p += 16) { const v = (bmp[p] + bmp[p + 1] + bmp[p + 2]) / 3; sum += v; sumSq += v * v; n++; if (prev) diff += Math.abs(v - (prev[p] + prev[p + 1] + prev[p + 2]) / 3); }
    const mean = sum / n;
    const small = img.resize({ width: 768 });
    out.grabs.push({ ms: Math.round(ms * 10) / 10, size, mean: Math.round(mean), std: Math.round(Math.sqrt(sumSq / n - mean * mean)), diffFromPrev: prev ? Math.round(diff / n * 10) / 10 : null, pngBytes: img.toPNG().length, png768Bytes: small.toPNG().length, jpeg768Bytes: small.toJPEG(80).length, });
    fs.writeFileSync(OUT_DIR + "/player-grab-" + (i + 1) + ".png", img.toPNG());
    prev = bmp;
    await sleep(1000);
  }
  const fullG0 = performance.now();
  const full = await win.webContents.capturePage();
  out.fullWindowGrab = { ms: Math.round((performance.now() - fullG0) * 10) / 10, size: full.getSize() };
  fs.writeFileSync(OUT_DIR + "/window.png", full.resize({ width: 1280 }).toPNG());
  out.events = await win.webContents.executeJavaScript("JSON.parse(JSON.stringify(window.__waSpike.events))");
  mark("done");
  return JSON.stringify(out);
})().catch((e) => JSON.stringify({ error: String(e && e.stack || e) }))`;

try {
  const { ready, send, close } = connect(await inspectorUrl());
  await ready;
  const inspectorAt = Date.now() - launchedAt;
  const response = await send("Runtime.evaluate", { expression: MAIN_SPIKE, awaitPromise: true, returnByValue: true, timeout: 120000 });
  close();
  const raw = response.result?.result?.value;
  const value = typeof raw === "string" ? JSON.parse(raw) : { error: JSON.stringify(response).slice(0, 4000), appLog: log.slice(-3000) };
  value.inspectorReadyMs = inspectorAt;
  value.appPath = appPath;
  writeFileSync(path.join(outDir, "player-spike.json"), JSON.stringify(value, null, 2));
  console.log(JSON.stringify(value, null, 2));
} catch (error) {
  console.error("spike failed:", error?.message ?? error);
  console.error(log.slice(-3000));
  process.exitCode = 1;
} finally {
  killAll();
}
