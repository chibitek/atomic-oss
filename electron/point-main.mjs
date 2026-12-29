// Show and tell (docs/chibitek/show-and-tell.md): hold Control-Option anywhere on this Mac, point or draw, let go, and
// what was pointed at goes to a bot. Off until the person turns it on for this Mac. Adapted from OpenMausBot's
// electron/point-main.mjs, with one finished capture per hold instead of parts that follow each other.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { classifyProtectedWindows } from "./atomic-live-privacy.mjs";
import { createPointChat } from "./point-chat.mjs";
import { createPointerHelper } from "./point-helper.mjs";
import { createPointCard } from "./point-panels.mjs";
import { askSite, captureLabel, describeCapture } from "./point-protocol.mjs";
import { createPointVoice } from "./point-voice.mjs";

export const POINTER_BUNDLE_NAME = "Atomic Pointer.app";
const ACCESS_WATCH_MS = 2_000;
const ACCESS_WATCH_FOR_MS = 3 * 60_000;
const PICTURE_WAIT_MS = 3_000;
const TAKEN_WAIT_MS = 400;
const PICTURE_MAX_BYTES = 8 * 1024 * 1024;
const KEPT_CAPTURES = 8;
const PICTURE_FOLDER = /^atomic-point-(\d+)-/;
const STRINGS = ["needsAccess", "allow", "ask", "send", "open", "close", "remove", "allowScreen", "sending", "thinking", "queued", "waiting", "failed", "noBot", "privateWindow", "listening",
  "barTranslate", "barExplain", "barAsk", "barMore", "barHide", "barOff", "translatePrompt", "explainPrompt", "explainPicturePrompt"];
const BAR_STRINGS = ["needsAccess", "allow", "barTranslate", "barExplain", "barAsk", "barMore", "barHide", "barOff"];
const HIDDEN_SITES = 200;

/** The helper is built for macOS 14 and later. */
export function pointerSupported(platform, version) {
  return platform === "darwin" && Number.parseInt(String(version ?? "").split(".")[0], 10) >= 14;
}

export function pointerHelperBinary({ isPackaged, resourcesPath, appPath, arch = process.arch }) {
  const bundle = isPackaged ? path.join(resourcesPath, POINTER_BUNDLE_NAME) : path.join(appPath, "dist-native", arch, POINTER_BUNDLE_NAME);
  const binary = path.join(bundle, "Contents", "MacOS", "pointer-helper");
  return existsSync(binary) ? binary : null;
}

/** The picture the helper wrote, read once and removed: only a file of its own directly inside `dir` is taken. */
export function takePicture(file, dir) {
  try {
    const found = realpathSync(file);
    if (path.dirname(found) !== realpathSync(dir) || !/^screen-\d+-\d+\.jpg$/.test(path.basename(found))) return null;
    const bytes = readFileSync(found);
    unlinkSync(found);
    return bytes.length > 0 && bytes.length <= PICTURE_MAX_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

/** Picture folders left by a run that crashed: each is named for the process that made it. */
export function sweepPictureFolders(tmpdir, { alive = running, own = process.pid } = {}) {
  let names = [];
  try { names = readdirSync(tmpdir); } catch { return; }
  for (const name of names) {
    const pid = Number(PICTURE_FOLDER.exec(name)?.[1]);
    if (pid && pid !== own && !alive(pid)) rmSync(path.join(tmpdir, name), { recursive: true, force: true });
  }
}

const sites = value => [...new Set((Array.isArray(value) ? value : []).filter(askSite))].slice(-HIDDEN_SITES);

export function readPointSettings(file) {
  try {
    const saved = JSON.parse(readFileSync(file, "utf8"));
    return { enabled: saved?.enabled === true, listen: saved?.listen !== false, bar: saved?.bar === true, hiddenSites: sites(saved?.hiddenSites) };
  } catch {
    return { enabled: false, listen: true, bar: false, hiddenSites: [] };
  }
}

/**
 * `available()`: this computer's own app and server. `helperBinary()`: the helper, or null. `request(route, init)`: a fetch
 * of this computer's server as its owner. `frontWindow()`: Atomic's own window when it is in front, else null.
 * `windowTitles()`: the titles of the windows on screen. `speech`: as point-voice.mjs takes it.
 * `openThread(target)`: shows a conversation in Atomic.
 */
export function createShowAndTell({ BrowserWindow, screen, spawn, userData, cardFile, available, supported, helperBinary, request, frontWindow, windowTitles, speech, isTrusted, openAccessibility, openScreenRecording, openMicrophone = () => {},
  openThread, openExternal = () => {}, onState = () => {}, log = () => {}, tmpdir = os.tmpdir(), ownerPid = process.pid, setTimer = setTimeout, clearTimer = clearTimeout, now = Date.now }) {
  const file = path.join(userData, "show-and-tell.json");
  let settings = readPointSettings(file);
  let context = { bot: null, chibi: null, strings: {}, accent: "#1084fe", dark: false };
  let access = { accessibility: false, screenRecording: false }, hipaa = null;
  /** The microphone for the speech app: macOS says only when asked, so null until then. */
  let microphone = null, askingMicrophone = null, listening = false;
  let pictures = null, count = 0, accessWatch = null, closed = false, cardWindow = null, askedScreen = false, thread = null, generation = 0;
  /** The Ask bar always talks to the Chief of Staff; a hold talks to the bot on screen. */
  let toChibi = false;
  const bot = () => (toChibi ? context.chibi : context.bot);
  const wanted = () => settings.enabled || settings.bar;
  /** The helper's number for each hold waiting on its picture; what the popup may still send; where each capture went. */
  const waiting = new Map(), held = new Map(), went = new Map(), asking = new Map();

  const keep = (map, key, value) => {
    map.set(key, value);
    for (const old of [...map.keys()].slice(0, -KEPT_CAPTURES)) map.delete(old);
  };
  const look = () => ({ accent: context.accent, dark: context.dark, bot: (listening && context.strings.listening) || (context.bot?.name ?? "") });
  const setup = () => ({ strings: context.strings, bot: bot()?.name ?? "", dark: context.dark, screenRecording: access.screenRecording });

  const chat = createPointChat({ request, onReply: value => card.send("point-card:reply", value) });
  const voice = createPointVoice({
    speech, setTimer, clearTimer,
    onWords: (id, words) => {
      const to = went.get(id);
      if (to === "card") card.send("point-card:words", { text: words });
      else if (to && !to.isDestroyed()) to.webContents.send("point:event", { kind: "words", id, text: words });
      else if (asking.has(id)) asking.get(id).words = words;
    },
    onListening: on => {
      if (on) microphone = true;
      if (listening === on) return;
      listening = on;
      helper.send("look", look());
    },
    onRefused: () => { microphone = false; publish(); },
  });

  const card = createPointCard({
    BrowserWindow, screen, file: cardFile, log, setTimer, clearTimer, now, openExternal,
    onClose: () => { helper.send("clear"); chat.stop(); held.clear(); thread = null; toChibi = false; },
    onWindow: id => { cardWindow = id; helper.send("exclude", { windows: [id] }); },
    onMessage: (channel, value) => {
      if (channel === "point-card:send") void send(value);
      else if (channel === "point-card:allow-screen") { askedScreen = true; helper.send("ask-screen-access"); }
      else if (channel === "point-card:open" && thread) { openThread(thread); card.close(); }
    },
  });

  async function send(value) {
    const mine = generation;
    const text = typeof value?.text === "string" ? value.text.slice(0, 20_000) : "";
    const captures = (Array.isArray(value?.ids) ? value.ids : []).map(id => held.get(id)).filter(Boolean);
    const target = bot();
    if (!text.trim() && !captures.length) return;
    try {
      if (!target) throw new Error(context.strings.noBot || "Open Atomic and choose a bot first.");
      // HIPAA mode may have come on while the input was open.
      if (!(await allowed())) { card.close(); return; }
      const sent = await chat.send({ botId: target.id, text, captures: captures.map(capture => (target.images ? capture : { ...capture, text: capture.plain, bytes: null })) });
      if (mine !== generation) return;
      thread = { botId: target.id, threadId: sent.threadId };
      held.clear();
      card.send("point-card:sent", { queued: sent.queued });
    } catch (error) {
      card.send("point-card:error", { message: String(error?.message ?? error).slice(0, 300) });
    }
  }

  /** HIPAA mode keeps the screen on this Mac: Show and tell is off then, and while the server cannot say. */
  async function allowed() {
    try {
      const response = await request("/api/hipaa", { signal: AbortSignal.timeout(5_000) });
      const body = response.ok ? await response.json() : null;
      hipaa = typeof body?.enabled === "boolean" ? body.enabled : null;
    } catch {
      hipaa = null;
    }
    return hipaa === false;
  }

  /** A private browser window on screen keeps the picture here. Without the titles nothing is known, so it stays too. */
  async function privateWindowShowing() {
    try {
      return classifyProtectedWindows(await windowTitles()) !== null;
    } catch {
      return true;
    }
  }

  /** Security: the page's window is looked at before the bar shows, and again when a button is pressed. */
  async function offerBar(event) {
    const mine = generation;
    if (!settings.bar || !context.chibi || settings.hiddenSites.includes(event.site)) return;
    if (classifyProtectedWindows([event.windowTitle ?? ""]) !== null) return;
    if (!(await allowed())) { publish(); apply(); return; }
    if (!closed && mine === generation && settings.bar) helper.send("bar-show", { id: event.id });
  }

  /** What a press of the bar asks. Without the picture there is nothing to explain, so that one waits for the person. */
  function barQuestion(event, bytes) {
    if (event.action === "translate") return { text: context.strings.translatePrompt ?? "", send: true };
    if (event.action !== "explain") return null;
    return event.selection ? { text: context.strings.explainPrompt ?? "", send: true }
      : { text: context.strings.explainPicturePrompt ?? "", send: bytes !== null && context.chibi?.images === true };
  }

  async function finish(event, picture) {
    const mine = generation;
    const id = event.number;
    let bytes = picture?.file && pictures ? takePicture(picture.file, pictures) : null;
    if (!(await allowed())) { voice.drop(); publish(); apply(); return; }
    if (event.action && (!settings.bar || classifyProtectedWindows([event.windowTitle ?? ""]) !== null)) return;
    let note = null;
    if (classifyProtectedWindows([event.windowTitle ?? ""]) !== null || (bytes && await privateWindowShowing())) {
      bytes = null;
      note = context.strings.privateWindow || null;
      if (classifyProtectedWindows([event.windowTitle ?? ""]) !== null) {
        event = { ...event, windowTitle: undefined, element: undefined, startElement: undefined };
      }
    }
    if (closed || mine !== generation || !wanted()) return;
    // A press starts a conversation of its own with the Chief of Staff.
    if (event.action) { card.close(); toChibi = true; }
    const plain = describeCapture(event);
    const view = { id, label: captureLabel(event), text: bytes ? describeCapture(event, { picture: true }) : plain, plain, bytes, note };
    const win = event.action || card.isOpen() ? null : frontWindow();
    const pending = { words: null };
    asking.set(id, pending);
    const taken = win ? await offer(win, view) : false;
    asking.delete(id);
    if (closed || mine !== generation) return;
    keep(went, id, taken ? win : "card");
    if (taken) { helper.send("clear"); win.webContents.send("point:event", { kind: "capture", ...view }); }
    else {
      keep(held, id, view);
      card.send("point-card:setup", setup());
      card.add(event, { id, label: view.label, bytes, note });
      const question = event.action ? barQuestion(event, bytes) : null;
      if (question?.text) card.send("point-card:question", question);
    }
    if (!pending.words) return;
    if (taken) win.webContents.send("point:event", { kind: "words", id, text: pending.words });
    else card.send("point-card:words", { text: pending.words });
  }

  const answers = new Map();
  /** The open conversation's message box may take it; no answer in time sends it to the input instead. */
  function offer(win, view) {
    return new Promise(resolve => {
      const done = taken => { clearTimer(timer); answers.delete(view.id); resolve(taken && !win.isDestroyed()); };
      const timer = setTimer(() => done(false), TAKEN_WAIT_MS);
      answers.set(view.id, { win, done });
      win.webContents.send("point:event", { kind: "offer", id: view.id });
    });
  }

  function pictureFolder() {
    if (!pictures) {
      sweepPictureFolders(tmpdir, { own: ownerPid });
      pictures = mkdtempSync(path.join(tmpdir, `atomic-point-${ownerPid}-`));
    }
    return pictures;
  }
  function dropPictures() {
    if (pictures) rmSync(pictures, { recursive: true, force: true });
    pictures = null;
  }
  function forget() {
    for (const entry of waiting.values()) clearTimer(entry.timer);
    waiting.clear();
  }

  const sendStrings = () => helper.send("strings", Object.fromEntries(BAR_STRINGS.map(key => [key, context.strings[key] ?? ""])));

  const helper = createPointerHelper({
    spawn, binary: helperBinary, ownerPid, log,
    onStart: () => {
      forget();
      voice.drop();
      sendStrings();
      helper.send("look", look());
      helper.send("modes", { hold: settings.enabled, bar: settings.bar });
      if (cardWindow) helper.send("exclude", { windows: [cardWindow] });
      helper.send("pictures", { directory: pictureFolder() });
      card.prepare();
    },
    onEvent: event => {
      switch (event.type) {
        case "ready":
          access = { accessibility: event.accessibility, screenRecording: event.screenRecording };
          card.send("point-card:setup", setup());
          publish();
          break;
        case "access":
          access.accessibility = event.accessibility;
          if (event.accessibility) helper.restart();
          publish();
          break;
        case "screen-access":
          access.screenRecording = event.screenRecording;
          // macOS asks only once: after a no, its pane in System Settings is the only way to grant it. A new grant is
          // seen by a fresh helper.
          if (event.screenRecording) helper.restart();
          else openScreenRecording();
          card.send("point-card:setup", setup());
          publish();
          break;
        case "trail":
          if (settings.listen && hipaa !== true && !askingMicrophone) voice.start();
          break;
        case "cancel":
          voice.drop();
          break;
        case "capture": {
          event.number = ++count;
          if (!event.action) voice.released(event.number);
          const settle = picture => { waiting.delete(event.id); void finish(event, picture).catch(error => log(`show and tell: ${error?.message ?? error}`)); };
          // Highlighted words come without a picture.
          if (event.selection) { settle(null); break; }
          waiting.set(event.id, { settle, timer: setTimer(() => settle(null), PICTURE_WAIT_MS) });
          break;
        }
        case "picture": {
          const entry = waiting.get(event.id);
          if (entry) { clearTimer(entry.timer); entry.settle(event); }
          else if (event.file && pictures) takePicture(event.file, pictures);
          break;
        }
        case "bar-offer":
          void offerBar(event);
          break;
        case "bar-hide":
          void feature.set({ hiddenSites: [...settings.hiddenSites, event.site] });
          break;
        case "bar-off":
          void feature.set({ bar: false });
          break;
        case "escape":
          card.close();
          break;
        case "allow":
          openAccessibility();
          watchAccess();
          break;
        case "log":
          log(`pointer helper: ${event.message}`);
          break;
      }
    },
  });

  /** After Allow: once macOS says yes, a new helper starts under the grant. */
  function watchAccess() {
    if (accessWatch) return;
    const until = now() + ACCESS_WATCH_FOR_MS;
    const check = () => {
      accessWatch = null;
      if (closed) return;
      if (isTrusted()) { access.accessibility = true; helper.restart(); publish(); return; }
      if (now() < until) accessWatch = setTimer(check, ACCESS_WATCH_MS);
    };
    accessWatch = setTimer(check, ACCESS_WATCH_MS);
  }

  /** Asked for when listening is turned on: macOS's question in the middle of a hold would take the hold's words. */
  function askMicrophone() {
    askingMicrophone ??= Promise.resolve(speech.askMicrophone()).catch(() => null).then(granted => {
      askingMicrophone = null;
      microphone = granted;
      publish();
      return granted;
    });
    return askingMicrophone;
  }

  function state() {
    const support = !supported ? "platform" : !available() ? "remote" : !helperBinary() ? "not-built" : "ok";
    return { support, enabled: settings.enabled, listen: settings.listen, bar: settings.bar, hiddenSites: settings.hiddenSites, hipaa: hipaa === true, accessibility: access.accessibility || (supported && isTrusted()), screenRecording: access.screenRecording, microphone };
  }
  const publish = () => onState(state());

  function apply() {
    if (!closed && wanted() && hipaa === false && state().support === "ok") {
      helper.start();
      helper.send("modes", { hold: settings.enabled, bar: settings.bar });
      return;
    }
    generation += 1;
    helper.stop();
    forget();
    voice.drop();
    card.close();
    held.clear();
    went.clear();
    dropPictures();
  }

  async function refresh() {
    if (wanted() && state().support === "ok") {
      await allowed();
      // A server still coming up cannot say yet: it is asked again.
      if (hipaa === null && !closed) setTimer(() => { if (hipaa === null && !closed) void refresh(); }, 5_000)?.unref?.();
    }
    apply();
    publish();
    return state();
  }

  const feature = {
    refresh,
    state,
    async set(patch) {
      const next = { ...settings };
      for (const key of ["enabled", "listen", "bar"]) if (typeof patch?.[key] === "boolean") next[key] = patch[key];
      if (Array.isArray(patch?.hiddenSites)) next.hiddenSites = sites(patch.hiddenSites);
      mkdirSync(userData, { recursive: true });
      writeFileSync(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      const listens = next.enabled && next.listen && !(settings.enabled && settings.listen);
      settings = next;
      if (!settings.listen) voice.drop();
      const now = await refresh();
      if (listens && now.support === "ok" && !now.hipaa) void askMicrophone();
      return now;
    },
    /** From Atomic's own page: the bot on screen, the app's words and colours. */
    setContext(value) {
      const named = bot => (typeof bot?.id === "string" && /^[\w-]{1,128}$/.test(bot.id) && typeof bot.name === "string" ? { id: bot.id, name: bot.name.slice(0, 40), images: bot.images === true } : null);
      const strings = {};
      for (const key of STRINGS) if (typeof value?.strings?.[key] === "string") strings[key] = value.strings[key].slice(0, 200);
      context = {
        strings,
        bot: named(value?.bot),
        chibi: named(value?.chibi),
        accent: /^#[0-9a-f]{6}$/i.test(value?.accent ?? "") ? value.accent : context.accent,
        dark: value?.dark === true,
      };
      sendStrings();
      helper.send("look", look());
    },
    /** A window's answer to a capture it was offered. */
    taken(win, id, taken) {
      const answer = answers.get(id);
      if (answer && answer.win === win) answer.done(taken === true);
    },
    async requestPermission(kind) {
      if (kind === "microphone") { if ((await askMicrophone()) === false) openMicrophone(); return; }
      if (kind === "accessibility") { openAccessibility(); watchAccess(); }
      else if (kind === "screen") { if (askedScreen || !helper.running()) openScreenRecording(); else { askedScreen = true; helper.send("ask-screen-access"); } }
    },
    close() {
      closed = true;
      if (accessWatch) clearTimer(accessWatch);
      apply();
      card.destroy();
    },
  };
  return feature;
}
