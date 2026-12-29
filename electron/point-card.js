// Show and tell's input: what was pointed at as chips, a question, and the bot's reply (electron/point-card.html).
const $ = id => document.getElementById(id);
const bridge = window.pointCard;
let strings = {}, bot = "", captures = [], busy = false, screenAccess = true;

const note = text => { $("note").textContent = text ?? ""; $("note").hidden = !text; };

function render() {
  $("who").textContent = bot;
  $("text").placeholder = $("text").ariaLabel = strings.ask ?? "";
  $("send").textContent = strings.send ?? "";
  $("open").textContent = strings.open ?? "";
  $("allow").textContent = strings.allowScreen ?? "";
  $("close").ariaLabel = strings.close ?? "";
  $("send").disabled = busy || (!$("text").value.trim() && captures.length === 0);
  $("allow").hidden = screenAccess;
}

function fit() {
  const box = document.querySelector("main").getBoundingClientRect();
  bridge.size(Math.ceil(box.width) + 28, Math.ceil(box.height) + 28);
}

function remove(id) {
  const gone = captures.find(capture => capture.id === id);
  if (gone?.url) URL.revokeObjectURL(gone.url);
  captures = captures.filter(capture => capture.id !== id);
  document.querySelector(`[data-capture="${id}"]`)?.remove();
  render();
}

function addChip(value) {
  const chip = document.createElement("div");
  chip.className = "chip";
  chip.dataset.capture = String(value.id);
  let url = null;
  if (value.bytes) {
    url = URL.createObjectURL(new Blob([value.bytes], { type: "image/jpeg" }));
    const image = document.createElement("img");
    image.src = url;
    image.alt = "";
    chip.append(image);
  }
  const label = document.createElement("span");
  label.textContent = value.label;
  const drop = document.createElement("button");
  drop.textContent = "✕";
  drop.ariaLabel = strings.remove ?? "";
  drop.addEventListener("click", () => remove(value.id));
  chip.append(label, drop);
  $("chips").append(chip);
  captures.push({ id: value.id, url });
  if (value.note) note(value.note);
}

function clearCaptures() {
  for (const capture of captures) if (capture.url) URL.revokeObjectURL(capture.url);
  captures = [];
  $("chips").replaceChildren();
}

function setBusy(next) {
  busy = next;
  bridge.mode(next);
}

function reset() {
  clearCaptures();
  $("text").value = "";
  $("asked").hidden = $("reply").hidden = $("open").hidden = true;
  $("asked").textContent = $("reply").textContent = "";
  note("");
  setBusy(false);
}

function send() {
  if ($("send").disabled) return;
  setBusy(true);
  note(strings.sending);
  bridge.send($("text").value, captures.map(capture => capture.id));
  render();
}

const on = {
  setup(value) {
    if (value.strings) strings = value.strings;
    if (typeof value.bot === "string") bot = value.bot;
    if (typeof value.dark === "boolean") document.documentElement.classList.toggle("dark", value.dark);
    if (typeof value.screenRecording === "boolean") screenAccess = value.screenRecording;
  },
  capture(value) { addChip(value); $("text").focus(); },
  question(value) { $("text").value = value.text; render(); if (value.send) send(); },
  words(value) { $("text").value = [$("text").value.trim(), value.text].filter(Boolean).join(" "); },
  sent(value) {
    $("asked").textContent = $("text").value.trim();
    $("asked").hidden = !$("asked").textContent;
    $("text").value = "";
    clearCaptures();
    $("reply").textContent = "";
    $("reply").hidden = true;
    $("open").hidden = false;
    note(value.queued ? strings.queued : strings.thinking);
    if (value.queued) setBusy(false);
  },
  reply(value) {
    if (value.text) {
      const end = $("reply").scrollHeight - $("reply").scrollTop - $("reply").clientHeight < 30;
      $("reply").textContent = value.text;
      $("reply").hidden = false;
      if (end) $("reply").scrollTop = $("reply").scrollHeight;
    }
    setBusy(value.busy === true && !value.waiting);
    note(value.error ? strings.failed : value.waiting ? strings.waiting : value.busy ? strings.thinking : "");
  },
  error(value) { setBusy(false); note(value.message || strings.failed); },
  reset,
};

bridge.listen((kind, value) => {
  on[kind]?.(value ?? {});
  render();
  fit();
});
new ResizeObserver(fit).observe(document.querySelector("main"));
$("text").addEventListener("input", () => {
  $("text").style.height = "auto";
  $("text").style.height = `${$("text").scrollHeight}px`;
  render();
});
$("text").addEventListener("keydown", event => {
  if (event.key === "Enter" && !event.shiftKey && !event.isComposing) { event.preventDefault(); send(); }
});
document.addEventListener("keydown", event => { if (event.key === "Escape") bridge.close(); });
$("send").addEventListener("click", send);
$("close").addEventListener("click", () => bridge.close());
$("open").addEventListener("click", () => bridge.open());
$("allow").addEventListener("click", () => bridge.allowScreen());
let from = null;
document.querySelector("header").addEventListener("pointerdown", event => {
  if (event.target.closest("button")) return;
  from = { x: event.screenX, y: event.screenY };
  event.currentTarget.setPointerCapture(event.pointerId);
});
document.querySelector("header").addEventListener("pointermove", event => {
  if (!from) return;
  bridge.drag(event.screenX - from.x, event.screenY - from.y);
  from = { x: event.screenX, y: event.screenY };
});
document.querySelector("header").addEventListener("pointerup", () => { from = null; });
