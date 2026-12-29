// Atomic Live HUD script (atomic-live-hud.html). Runs sandboxed with context
// isolation; window.atomicLive (atomic-live-preload.cjs) is its only bridge. It
// shows the session and the hands-free mic (src/lib/atomic-live-voice.ts) as
// Chibi's animated emblem over a status pill, opens the controls on hover,
// focus or a press on the status, and sends the person's buttons and typed
// requests. Nothing here is logged.
"use strict";

const el = (id) => document.getElementById(id);
let state = "active";
let mic = "off";
let heard = "";
// From PR #972: the privacy shield, the voice mode badge, whether Atomic Live
// is speaking (Interrupt shows), and the last timed action receipts.
let shield = null;
let voiceMode = "off";
let speaking = false;
let receipts = [];
let detailText = "";
let botName = "Atomic Live";
let strings = {
  pause: "Pause", resume: "Resume", stop: "Stop", placeholder: "Say or type what to do", send: "Send",
  mute: "Mute", unmute: "Unmute", retry: "Try again", listening: "Listening. Just talk, or type here.",
  muted: "Mic is off. Type here, or turn the mic on.", micPaused: "Paused. Resume to listen again.",
  micDenied: "Atomic Live needs Microphone and Speech Recognition access. Type here instead.",
  micUnavailable: "Voice isn't available right now. Type here instead.",
  statusListening: "Listening", statusHearing: "Hearing you", statusThinking: "Thinking",
  statusPaused: "Paused", statusMuted: "Muted", statusMicOff: "Mic off",
  incognitoShield: "Incognito Shield",
  duplex: "Duplex", localVoice: "Local", bargeIn: "Interrupt", speaking: "Speaking...",
};

function placeholder() {
  if (mic === "hearing" && heard) return heard;
  if (speaking) return strings.speaking;
  if (mic === "listening") return strings.listening;
  if (mic === "muted") return strings.muted;
  if (mic === "paused") return strings.micPaused;
  return strings.placeholder;
}

/** The pill's short status and the emblem's motion, from the session and mic. */
function mood() {
  if (state === "paused" || mic === "paused") return ["paused", strings.statusPaused];
  if (state === "working" || speaking) return ["thinking", speaking && state !== "working" ? strings.speaking : strings.statusThinking];
  if (mic === "muted") return ["muted", strings.statusMuted];
  if (mic === "denied" || mic === "unavailable") return ["off", strings.statusMicOff];
  // "off" is the mic before it starts: Atomic Live is on and about to listen.
  if (mic === "hearing") return ["hearing", strings.statusHearing];
  return ["listening", strings.statusListening];
}

// The controls open while the pointer is over the HUD, while something inside
// has keyboard focus, while pinned by pressing the status, and whenever the
// mic needs attention (denied or unavailable), so its notice and Try again show.
let hovering = false;
let pinned = false;
let closeTimer = 0;

function micBlocked() {
  return mic === "denied" || mic === "unavailable";
}

function fitWindow() {
  const box = el("hud").getBoundingClientRect();
  window.atomicLive.resize?.({ width: Math.ceil(box.width), height: Math.ceil(box.height) });
}

function setOpen(open) {
  const controls = el("controls");
  if (controls.hidden === !open) return;
  if (!open && controls.contains(document.activeElement)) el("status").focus({ preventScroll: true });
  controls.hidden = !open;
  el("hud").classList.toggle("open", open);
  el("status").setAttribute("aria-expanded", String(open));
  fitWindow();
}

function refreshOpen() {
  const focusInside = el("hud").contains(document.activeElement) && document.activeElement !== document.body;
  setOpen(hovering || pinned || focusInside || micBlocked());
}

function paintReceipts() {
  const container = el("receipts");
  container.textContent = "";
  if (!receipts.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  for (const r of receipts.slice(-3)) {
    const chip = document.createElement("span");
    chip.className = "receipt-row";
    const dot = document.createElement("i");
    dot.className = "receipt-dot" + (r && r.outcome && r.outcome !== "ok" ? " " + r.outcome : "");
    const lbl = document.createElement("span");
    lbl.className = "receipt-label";
    lbl.textContent = (r && r.label) || "";
    chip.appendChild(dot);
    chip.appendChild(lbl);
    if (r && typeof r.durationMs === "number") {
      const ms = document.createElement("span");
      ms.className = "receipt-ms";
      ms.textContent = r.durationMs + "ms";
      chip.appendChild(ms);
    }
    chip.title = lbl.textContent;
    container.appendChild(chip);
  }
}

function paint() {
  el("toggle").textContent = state === "paused" ? strings.resume : strings.pause;
  el("stop").setAttribute("aria-label", strings.stop);
  el("stop").title = strings.stop;
  el("send").textContent = strings.send;
  el("retry").textContent = strings.retry;
  el("dot").className = "dot " + (shield ? "shielded" : speaking ? "speaking" : state);
  el("bot").textContent = botName;
  const input = el("text");
  input.placeholder = placeholder();
  input.setAttribute("aria-label", strings.placeholder);
  input.classList.toggle("heard", mic === "hearing" && Boolean(heard));
  el("wave").className = "wave " + (speaking && mic !== "hearing" ? "speaking" : mic);

  const modeEl = el("voice-mode");
  modeEl.hidden = voiceMode === "off";
  modeEl.className = "badge " + (voiceMode === "duplex" ? "duplex" : "local");
  modeEl.textContent = voiceMode === "duplex" ? strings.duplex : strings.localVoice;

  const shieldEl = el("shield");
  shieldEl.hidden = !shield;
  const mark = el("shield-mark");
  mark.hidden = !shield;
  const shieldName = shield === "incognito" ? strings.incognitoShield : "";
  // The shield badge already names it; do not repeat the same words as the detail.
  el("detail").hidden = !detailText || (Boolean(shield) && detailText === shieldName);
  mark.title = shieldName;
  mark.setAttribute("aria-label", shieldName);
  shieldEl.textContent = shield === "incognito" ? strings.incognitoShield : "";

  // Interrupt (barge-in) sits in the pill, so it is one click away while
  // Atomic Live speaks or the bot works, without opening the controls.
  const bargeEl = el("barge");
  bargeEl.hidden = !(speaking || state === "working");
  bargeEl.textContent = strings.bargeIn;
  paintReceipts();
  const micButton = el("mic");
  const live = mic === "listening" || mic === "hearing";
  micButton.hidden = mic === "off" || mic === "denied" || mic === "unavailable";
  micButton.disabled = mic === "paused";
  micButton.textContent = mic === "muted" ? strings.unmute : strings.mute;
  micButton.classList.toggle("on", live);
  micButton.setAttribute("aria-pressed", String(mic === "muted"));
  const blocked = micBlocked();
  el("notice").hidden = !blocked;
  el("retry").hidden = !blocked;
  el("notice-text").textContent = mic === "denied" ? strings.micDenied : mic === "unavailable" ? strings.micUnavailable : "";
  const [motion, label] = mood();
  el("hud").dataset.mood = motion;
  el("label").textContent = label;
  refreshOpen();
  fitWindow();
}

window.atomicLive.onStatus((status) => {
  if (status.strings) strings = { ...strings, ...status.strings };
  state = status.state || state;
  if (status.label) botName = status.label;
  el("detail").textContent = status.detail || "";
  detailText = status.detail || "";
  if ("shield" in status) shield = status.shield || null;
  if ("voiceMode" in status) voiceMode = status.voiceMode === "duplex" || status.voiceMode === "local" ? status.voiceMode : "off";
  if ("speaking" in status) speaking = Boolean(status.speaking);
  if ("receipts" in status) receipts = Array.isArray(status.receipts) ? status.receipts : [];
  paint();
});
window.atomicLive.onMic((view) => {
  mic = view.mic || "off";
  heard = view.heard || "";
  paint();
});
el("toggle").addEventListener("click", () => window.atomicLive.act(state === "paused" ? "resume" : "pause"));
el("stop").addEventListener("click", () => window.atomicLive.act("stop"));
el("barge")?.addEventListener("click", () => window.atomicLive.act("barge-in"));
el("mic").addEventListener("click", () => window.atomicLive.act(mic === "muted" ? "unmute" : "mute"));
el("retry").addEventListener("click", () => window.atomicLive.act("mic-retry"));
el("ask").addEventListener("submit", (event) => {
  event.preventDefault();
  const text = el("text").value.trim();
  if (!text) return;
  el("text").value = "";
  window.atomicLive.act("utterance", text);
});

el("status").addEventListener("click", () => {
  // Pressing the status pins the controls open (for typing without hovering)
  // or unpins them again.
  pinned = !pinned;
  refreshOpen();
  if (pinned) el("text").focus({ preventScroll: true });
});
const hud = el("hud");
hud.addEventListener("mouseenter", () => {
  clearTimeout(closeTimer);
  hovering = true;
  refreshOpen();
});
hud.addEventListener("mouseleave", () => {
  // A short grace so crossing the small gap between pieces does not flicker.
  clearTimeout(closeTimer);
  closeTimer = setTimeout(() => {
    hovering = false;
    refreshOpen();
  }, 220);
});
hud.addEventListener("focusin", () => refreshOpen());
hud.addEventListener("focusout", () => setTimeout(refreshOpen, 0));
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || el("controls").hidden || pinned || micBlocked()) return;
  pinned = false;
  hovering = false;
  setOpen(false);
});

if (typeof ResizeObserver === "function") new ResizeObserver(() => fitWindow()).observe(hud);
paint();
