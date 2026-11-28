// The chat webview. Everything from Atomic is rendered with DOM nodes and
// textContent; nothing reaches innerHTML. The host posts the whole state; the
// message list is reconciled by id so the one-second refresh leaves scroll
// position, selection and expanded steps alone.

import type { ChatViewState, ViewMessage } from "../chat-model";
import { dictationText } from "../composer";
import type { ImageRef } from "../images";
import { relativeTime, type HistoryEntry } from "../history";
import { parseBlocks, type Block, type Inline } from "../markdown";
import { restoredDraft } from "../queue";
import { planRender } from "../render-plan";
import { filterSlash, slashQuery, type SlashCommand } from "../slash";
import { stepsLabel, workingLabel } from "../work-status";

declare function acquireVsCodeApi(): { postMessage(message: unknown): void; getState(): unknown; setState(state: unknown): void };

const vscode = acquireVsCodeApi();
const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const scroller = byId("scroller");
const messagesEl = byId("messages");
const tail = byId("tail");
const input = byId<HTMLTextAreaElement>("input");
const sendButton = byId<HTMLButtonElement>("send");
const menu = byId("menu");
const pill = byId("new-pill");
const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

let state: ChatViewState | undefined;
let rendered: Array<{ id: string; signature: string }> = [];
const nodes = new Map<string, HTMLElement>();
const expandedSteps = new Set<string>();
let stickToBottom = true;
let homeSignature = "";
let tailSignature = "";
let dictationBase: string | undefined;
let workingTimer: ReturnType<typeof setInterval> | undefined;
/** Image data URLs by id: composer chips and transcript images. */
const imageUrls = new Map<string, string>();
const imageRequested = new Set<string>();

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function post(message: Record<string, unknown>): void {
  vscode.postMessage(message);
}

// ---- markdown ----

function renderInline(parent: HTMLElement, items: Inline[]): void {
  for (const item of items) {
    switch (item.type) {
      case "text":
        parent.appendChild(document.createTextNode(item.text));
        break;
      case "br":
        parent.appendChild(el("br"));
        break;
      case "code":
        parent.appendChild(el("code", "", item.text));
        break;
      case "strong":
      case "em": {
        const node = el(item.type === "strong" ? "strong" : "em");
        renderInline(node, item.children);
        parent.appendChild(node);
        break;
      }
      case "link": {
        const link = el("a");
        link.href = item.href;
        link.title = item.href;
        link.addEventListener("click", (event) => {
          event.preventDefault();
          post({ type: "openLink", href: item.href });
        });
        renderInline(link, item.children);
        parent.appendChild(link);
        break;
      }
    }
  }
}

function copyButton(text: () => string, label = "Copy"): HTMLButtonElement {
  const button = el("button", "copy-button", label);
  button.type = "button";
  button.setAttribute("aria-label", label === "Copy" ? "Copy code" : label);
  button.addEventListener("click", () => {
    post({ type: "copy", text: text() });
    button.textContent = "Copied";
    setTimeout(() => { button.textContent = label; }, 1_500);
  });
  return button;
}

function renderBlocks(parent: HTMLElement, blocks: Block[]): void {
  for (const block of blocks) {
    switch (block.type) {
      case "paragraph": {
        const p = el("p");
        renderInline(p, block.children);
        parent.appendChild(p);
        break;
      }
      case "heading": {
        const heading = el(`h${Math.min(6, block.level + 2)}` as "h3");
        heading.classList.add("md-heading", `md-h${block.level}`);
        renderInline(heading, block.children);
        parent.appendChild(heading);
        break;
      }
      case "code": {
        const wrap = el("div", "codeblock");
        const head = el("div", "codeblock-head");
        head.appendChild(el("span", "codeblock-lang", block.lang || "text"));
        head.appendChild(copyButton(() => block.text));
        const pre = el("pre");
        pre.appendChild(el("code", "", block.text));
        pre.tabIndex = 0;
        pre.setAttribute("aria-label", `${block.lang || "Code"} block`);
        wrap.append(head, pre);
        parent.appendChild(wrap);
        break;
      }
      case "list": {
        const list = el(block.ordered ? "ol" : "ul");
        if (block.ordered && block.start !== 1) (list as HTMLOListElement).start = block.start;
        for (const item of block.items) {
          const li = el("li");
          renderBlocks(li, item);
          list.appendChild(li);
        }
        parent.appendChild(list);
        break;
      }
      case "quote": {
        const quote = el("blockquote");
        renderBlocks(quote, block.children);
        parent.appendChild(quote);
        break;
      }
      case "table": {
        const scroll = el("div", "table-scroll");
        const table = el("table");
        const headRow = el("tr");
        block.header.forEach((cell, column) => {
          const th = el("th");
          if (block.align[column]) th.style.textAlign = block.align[column]!;
          renderInline(th, cell);
          headRow.appendChild(th);
        });
        const thead = el("thead");
        thead.appendChild(headRow);
        const tbody = el("tbody");
        for (const row of block.rows) {
          const tr = el("tr");
          row.forEach((cell, column) => {
            const td = el("td");
            if (block.align[column]) td.style.textAlign = block.align[column]!;
            renderInline(td, cell);
            tr.appendChild(td);
          });
          tbody.appendChild(tr);
        }
        table.append(thead, tbody);
        scroll.appendChild(table);
        parent.appendChild(scroll);
        break;
      }
      case "rule":
        parent.appendChild(el("hr"));
        break;
    }
  }
}

// ---- messages ----

function liveSteps(message: ViewMessage, index: number, all: ViewMessage[]): boolean {
  return message.role === "steps" && index === all.length - 1 && state?.status === "working";
}

function signatureOf(message: ViewMessage, index: number, all: ViewMessage[]): string {
  return JSON.stringify([message.role, message.author, message.text, message.steps, message.durationMs, message.pending, message.images?.map((image) => image.id), liveSteps(message, index, all), state?.botName]);
}

function stepsNode(message: ViewMessage, live: boolean): HTMLElement {
  const steps = message.steps ?? [];
  const wrap = el("div", "steps");
  const toggle = el("button", "steps-toggle");
  toggle.type = "button";
  const failed = steps.filter((step) => !step.ok).length;
  toggle.append(el("span", "steps-caret", "›"), el("span", "", stepsLabel({ count: steps.length, failed, live, durationMs: message.durationMs })));
  const list = el("ol", "steps-list");
  for (const step of steps) list.appendChild(el("li", step.ok ? "" : "failed", step.ok ? step.name : `${step.name} (failed)`));
  const setOpen = (open: boolean) => {
    wrap.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    list.hidden = !open;
  };
  setOpen(expandedSteps.has(message.id));
  toggle.addEventListener("click", () => {
    const open = !expandedSteps.has(message.id);
    if (open) expandedSteps.add(message.id);
    else expandedSteps.delete(message.id);
    setOpen(open);
  });
  wrap.append(toggle, list);
  return wrap;
}

// ---- images ----

function imageElement(id: string, alt: string, className: string): HTMLImageElement {
  const img = el("img", className);
  img.alt = alt;
  img.dataset.imageId = id;
  const url = imageUrls.get(id);
  if (url) img.src = url;
  else if (!imageRequested.has(id)) {
    imageRequested.add(id);
    post({ type: "loadImage", id });
  }
  return img;
}

function imagesNode(images: ImageRef[]): HTMLElement {
  const wrap = el("div", "msg-images");
  for (const image of images) {
    const button = el("button", "msg-image");
    button.type = "button";
    button.title = image.name;
    button.setAttribute("aria-label", `Open image ${image.name}`);
    button.appendChild(imageElement(image.id, image.name, ""));
    button.addEventListener("click", () => openLightbox(image.id, image.name, button));
    wrap.appendChild(button);
  }
  return wrap;
}

const lightbox = byId("lightbox");
let lightboxReturn: HTMLElement | undefined;

function openLightbox(id: string, name: string, from: HTMLElement): void {
  const url = imageUrls.get(id);
  if (!url) return;
  const img = byId<HTMLImageElement>("lightbox-image");
  img.src = url;
  img.alt = name;
  lightboxReturn = from;
  lightbox.hidden = false;
  byId("lightbox-close").focus();
}

function closeLightbox(): void {
  if (lightbox.hidden) return;
  lightbox.hidden = true;
  byId<HTMLImageElement>("lightbox-image").removeAttribute("src");
  lightboxReturn?.focus();
}

lightbox.addEventListener("click", (event) => {
  if (event.target !== byId("lightbox-image")) closeLightbox();
});
lightbox.addEventListener("keydown", (event) => {
  if (event.key === "Escape" || event.key === "Tab") {
    event.preventDefault();
    if (event.key === "Escape") closeLightbox();
  }
});

/** Pasted, dropped or picked image files go to the extension, which checks the limits. */
function attachImageFiles(files: Iterable<File>): boolean {
  let any = false;
  for (const file of files) {
    if (!file.type.startsWith("image/")) continue;
    any = true;
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      const comma = url.indexOf(",");
      if (comma < 0) return;
      post({ type: "addImage", name: file.name || "Pasted image", mime: file.type, base64: url.slice(comma + 1) });
    };
    reader.readAsDataURL(file);
  }
  return any;
}

function messageNode(message: ViewMessage, index: number, all: ViewMessage[]): HTMLElement {
  if (message.role === "steps") return stepsNode(message, liveSteps(message, index, all));
  if (message.role === "interrupted") {
    const row = el("div", "interrupted");
    row.append(el("span", "interrupted-mark"), el("span", "", message.text));
    return row;
  }
  if (message.role === "event") {
    const event = el("div", "event");
    event.append(el("span", "event-dot"), el("span", "", message.text));
    return event;
  }
  const article = el("article", `msg msg-${message.role}${message.pending ? " pending" : ""}`);
  article.setAttribute("aria-label", message.role === "you" ? "You said" : `${message.author} said`);
  if (message.role === "bot" && state && message.author !== state.botName) article.appendChild(el("div", "author", message.author));
  const body = el("div", "body");
  if (message.markdown) renderBlocks(body, parseBlocks(message.text));
  else body.textContent = message.text;
  if (message.text) article.appendChild(body);
  if (message.images?.length) article.appendChild(imagesNode(message.images));
  if (message.role === "bot") {
    const actions = el("div", "msg-actions");
    actions.appendChild(copyButton(() => message.text, "Copy"));
    actions.lastElementChild!.setAttribute("aria-label", "Copy reply");
    article.appendChild(actions);
  }
  if (message.role === "you") {
    requestAnimationFrame(() => {
      if (body.scrollHeight <= 260) return;
      article.classList.add("clamped");
      const more = el("button", "show-more", "Show more");
      more.type = "button";
      more.setAttribute("aria-expanded", "false");
      more.addEventListener("click", () => {
        const clamped = article.classList.toggle("clamped");
        more.textContent = clamped ? "Show more" : "Show less";
        more.setAttribute("aria-expanded", String(!clamped));
      });
      article.appendChild(more);
    });
  }
  return article;
}

function atBottom(): boolean {
  return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 32;
}

function scrollToBottom(): void {
  scroller.scrollTop = scroller.scrollHeight;
  pill.hidden = true;
}

function renderMessages(messages: ViewMessage[]): boolean {
  const next = messages.map((message, index) => ({ id: message.id, signature: signatureOf(message, index, messages) }));
  const plan = planRender(rendered, next);
  if (plan.unchanged) return false;
  for (const id of plan.removed) {
    nodes.get(id)?.remove();
    nodes.delete(id);
  }
  let cursor: ChildNode | null = messagesEl.firstChild;
  plan.items.forEach((item, index) => {
    let node = item.reuse ? nodes.get(item.id) : undefined;
    if (!node) {
      const old = nodes.get(item.id);
      if (old) {
        if (old === cursor) cursor = old.nextSibling;
        old.remove();
      }
      node = messageNode(messages[index], index, messages);
      node.dataset.id = item.id;
      nodes.set(item.id, node);
    }
    if (node === cursor) cursor = cursor.nextSibling;
    else messagesEl.insertBefore(node, cursor);
  });
  rendered = next;
  return true;
}

function tickWorking(): void {
  const label = document.getElementById("working-label");
  if (!label || !state) {
    if (workingTimer) clearInterval(workingTimer);
    workingTimer = undefined;
    return;
  }
  label.textContent = state.stopping ? "Stopping…" : workingLabel(state.workingSince, Date.now());
}

function renderTail(current: ChatViewState): boolean {
  const signature = JSON.stringify([current.status, current.error, current.retry, current.botName, current.mode, current.workingSince, current.stopping]);
  if (signature === tailSignature) return false;
  tailSignature = signature;
  tail.replaceChildren();
  if (current.status === "working") {
    const row = el("div", "working");
    row.append(el("span", "working-spinner"), el("span", "", ""));
    row.lastElementChild!.id = "working-label";
    // The label ticks every second; only its start is announced.
    row.setAttribute("aria-label", `${current.botName} is working`);
    tail.appendChild(row);
    tickWorking();
    workingTimer ??= setInterval(tickWorking, 1_000);
  }
  if (current.status === "needs-person") {
    const card = el("div", "approval");
    card.setAttribute("role", "status");
    const text = el("div", "approval-text");
    text.append(el("strong", "", "Waiting for your approval in Atomic"), el("span", "muted", `${current.botName} needs you to answer in the Atomic app before it can continue.`));
    const open = el("button", "primary", "Open Atomic");
    open.type = "button";
    open.addEventListener("click", () => post({ type: "openAtomic" }));
    card.append(text, open);
    tail.appendChild(card);
  }
  if ((current.status === "stalled" || current.status === "failed") && !current.error) {
    tail.appendChild(el("div", "event", `${current.botName} ${current.status === "stalled" ? "stalled" : "stopped with an error"}. The details are in Atomic.`));
  }
  if (current.error) {
    const row = el("div", "error-row");
    row.setAttribute("role", "alert");
    row.appendChild(el("span", "", current.error));
    if (current.retry) {
      const retry = el("button", "secondary", "Retry");
      retry.type = "button";
      retry.addEventListener("click", () => post({ type: "retry" }));
      row.appendChild(retry);
    }
    tail.appendChild(row);
  }
  return true;
}

// ---- home ----

function statusDot(status: HistoryEntry["status"]): HTMLElement {
  const dot = el("span", `status-dot ${status}`);
  if (status !== "idle") dot.setAttribute("aria-label", status === "working" ? "Working" : "Waiting for you");
  else dot.setAttribute("aria-hidden", "true");
  return dot;
}

function folderName(path: string | undefined): string {
  return path ? path.split(/[\\/]/).filter(Boolean).pop() ?? path : "";
}

function renderHome(current: ChatViewState, force = false): void {
  const home = current.home;
  if (!home) return;
  const now = Date.now();
  const signature = JSON.stringify([home, Math.floor(now / 60_000)]);
  if (!force && signature === homeSignature) return;
  homeSignature = signature;
  const scope = byId("scope");
  scope.textContent = home.scope === "all" ? "This workspace" : "View all";
  scope.setAttribute("aria-label", home.scope === "all" ? "Show this workspace's chats" : "Show chats from every workspace");
  const list = byId("history");
  const focusedThread = (document.activeElement as HTMLElement | null)?.dataset?.thread;
  list.replaceChildren();
  for (const entry of home.entries) {
    const li = el("li");
    const button = el("button", "history-item");
    button.type = "button";
    button.dataset.thread = entry.threadId;
    const title = el("span", "history-title", entry.title);
    const meta = el("span", "history-meta");
    const where = home.scope === "all" && entry.folder ? ` · ${folderName(entry.folder)}` : "";
    meta.textContent = `${entry.botName}${where}`;
    const time = el("span", "history-time", relativeTime(entry.createdAt, now));
    const text = el("span", "history-text");
    text.append(title, meta);
    button.append(statusDot(entry.status), text, time);
    button.addEventListener("click", () => post({ type: "openChat", botId: entry.botId, threadId: entry.threadId }));
    li.appendChild(button);
    list.appendChild(li);
    if (focusedThread === entry.threadId) button.focus();
  }
  const empty = byId("history-empty");
  empty.hidden = home.entries.length > 0 || welcomeVisible(current);
  const bot = current.bots.find((candidate) => candidate.id === current.nextBotId)?.name ?? current.botName;
  empty.textContent = home.loading
    ? "Loading chats…"
    : home.scope === "all" ? "No editor chats yet." : `No chats in this workspace yet. Ask ${bot} anything below.`;
}

// ---- composer ----

function autoGrow(): void {
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 220)}px`;
}

function composerBotName(current: ChatViewState): string {
  if (current.mode === "home") return current.bots.find((bot) => bot.id === current.nextBotId)?.name ?? current.botName;
  return current.botName;
}

/** The bot is on a turn in this chat: sends queue, and the empty composer offers Stop. */
function botWorking(current: ChatViewState): boolean {
  return current.mode === "chat" && Boolean(current.threadId) && (current.status === "working" || current.status === "needs-person");
}

function stopMode(): boolean {
  return Boolean(state && botWorking(state) && !input.value.trim() && !state.attachments.length);
}

function syncSendButton(): void {
  if (!state) return;
  const empty = !input.value.trim() && !state.attachments.length;
  const stop = stopMode();
  sendButton.classList.toggle("stop", stop);
  sendButton.classList.toggle("busy", stop && state.stopping);
  sendButton.disabled = stop ? state.stopping : empty;
  const label = stop ? (state.stopping ? "Stopping…" : "Stop (Esc)") : botWorking(state) ? "Queue message (Enter)" : "Send (Enter)";
  sendButton.setAttribute("aria-label", label.replace(/ \(.*\)$/, ""));
  sendButton.title = label;
}

function renderQueue(current: ChatViewState): void {
  const list = byId("queue");
  list.replaceChildren();
  list.hidden = !current.queued.length;
  for (const item of current.queued) {
    const li = el("li", "queued-chip");
    li.title = item.preview;
    li.append(el("span", "queued-tag", "Queued"), el("span", "queued-text", item.preview));
    const remove = el("button", "file-chip-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove queued message: ${item.preview}`);
    remove.addEventListener("click", () => {
      post({ type: "unqueue", id: item.id });
      input.focus();
    });
    li.appendChild(remove);
    list.appendChild(li);
  }
}

function renderComposer(current: ChatViewState): void {
  const name = composerBotName(current);
  input.placeholder = botWorking(current) ? "Queue another message…" : `Ask ${name}…`;
  renderQueue(current);
  byId("bot-chip-name").textContent = name;
  byId("bot-chip").setAttribute("aria-label", `Bot: ${name}. Change bot`);
  const chips = byId("chips");
  chips.replaceChildren();
  chips.hidden = !current.attachments.length;
  for (const attachment of current.attachments) {
    const li = el("li", attachment.image ? "file-chip image-chip" : "file-chip");
    li.title = attachment.detail;
    if (attachment.image) li.appendChild(imageElement(attachment.id, "", "chip-thumb"));
    li.appendChild(el("span", "file-chip-label", attachment.label));
    const remove = el("button", "file-chip-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove ${attachment.label}`);
    remove.addEventListener("click", () => {
      post({ type: "detach", id: attachment.id });
      input.focus();
    });
    li.appendChild(remove);
    chips.appendChild(li);
  }
  const mic = byId<HTMLButtonElement>("mic");
  mic.hidden = !current.dictation;
  mic.classList.toggle("recording", current.dictating);
  mic.setAttribute("aria-pressed", String(current.dictating));
  const shortcut = isMac ? "Cmd+D" : "Ctrl+D";
  mic.setAttribute("aria-label", current.dictating ? `Stop dictation (${shortcut})` : `Dictate (${shortcut})`);
  mic.title = current.dictating ? `Stop dictation (${shortcut})` : `Dictate (${shortcut})`;
  if (current.dictating && dictationBase === undefined) dictationBase = input.value;
  if (!current.dictating) dictationBase = undefined;
  const note = byId("composer-note");
  const noteText = current.stopNote ?? current.attachNote ?? current.dictationNote;
  note.hidden = !noteText;
  note.textContent = noteText ?? "";
  syncSendButton();
}

function stop(): void {
  if (state && botWorking(state) && !state.stopping) post({ type: "stop" });
}

function send(): void {
  if (!state || sendButton.disabled) return;
  if (stopMode()) return stop();
  closeSlash();
  post({ type: "send", text: input.value });
  input.value = "";
  saveDraft();
  autoGrow();
  stickToBottom = true;
  syncSendButton();
}

function saveDraft(): void {
  vscode.setState({ draft: input.value });
}

// ---- menus ----

type MenuItem = { label: string; detail?: string; checked?: boolean; run(): void };
let menuAnchor: HTMLElement | undefined;

function closeMenu(returnFocus = true): void {
  if (menu.hidden) return;
  menu.hidden = true;
  menu.replaceChildren();
  menuAnchor?.setAttribute("aria-expanded", "false");
  if (returnFocus) menuAnchor?.focus();
  menuAnchor = undefined;
}

function openMenu(anchor: HTMLElement, label: string, items: MenuItem[], caption?: string): void {
  if (menuAnchor === anchor) return closeMenu();
  closeMenu(false);
  closeSlash();
  menuAnchor = anchor;
  anchor.setAttribute("aria-expanded", "true");
  menu.setAttribute("aria-label", label);
  if (caption) menu.appendChild(el("div", "menu-caption", caption));
  const buttons = items.map((item) => {
    const button = el("button", "menu-item");
    button.type = "button";
    button.setAttribute("role", item.checked === undefined ? "menuitem" : "menuitemradio");
    if (item.checked !== undefined) button.setAttribute("aria-checked", String(item.checked));
    button.tabIndex = -1;
    button.append(el("span", "menu-check", item.checked ? "✓" : ""), el("span", "menu-label", item.label));
    if (item.detail) button.appendChild(el("span", "menu-detail", item.detail));
    button.addEventListener("click", () => {
      closeMenu();
      item.run();
    });
    menu.appendChild(button);
    return button;
  });
  menu.hidden = false;
  const box = anchor.getBoundingClientRect();
  const composer = byId("composer").getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(box.left, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.bottom = `${window.innerHeight - composer.top + 4}px`;
  (buttons.find((_, index) => items[index].checked) ?? buttons[0])?.focus();
}

menu.addEventListener("keydown", (event) => {
  const buttons = [...menu.querySelectorAll<HTMLButtonElement>(".menu-item")];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  } else if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    buttons[event.key === "Home" ? 0 : buttons.length - 1]?.focus();
  } else if (event.key === "Escape") {
    event.preventDefault();
    closeMenu();
  } else if (event.key === "Tab") {
    closeMenu(false);
  }
});
document.addEventListener("mousedown", (event) => {
  if (!menu.hidden && !menu.contains(event.target as Node) && !menuAnchor?.contains(event.target as Node)) closeMenu(false);
});

byId("attach").addEventListener("click", () => openMenu(byId("attach"), "Attach", [
  { label: "Add current file", run: () => post({ type: "attach", kind: "file" }) },
  { label: "Add selection", run: () => post({ type: "attach", kind: "selection" }) },
  { label: "Add files…", run: () => post({ type: "attach", kind: "files" }) },
  { label: "Add image…", detail: "Or paste or drop one", run: () => post({ type: "attach", kind: "image" }) },
]));

input.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.items ?? [])].filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file): file is File => Boolean(file));
  if (attachImageFiles(files) && !event.clipboardData?.getData("text/plain")) event.preventDefault();
});

const dropHint = byId("drop-hint");
const carriesFiles = (event: DragEvent) => [...(event.dataTransfer?.types ?? [])].includes("Files");
document.addEventListener("dragover", (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  dropHint.hidden = false;
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) dropHint.hidden = true;
});
document.addEventListener("drop", (event) => {
  dropHint.hidden = true;
  if (!carriesFiles(event)) return;
  event.preventDefault();
  attachImageFiles(event.dataTransfer?.files ?? []);
  input.focus();
});

function openBotMenu(): void {
  if (!state) return;
  const current = state;
  const inThread = Boolean(current.threadId) && current.mode === "chat";
  const items = current.bots.map((bot) => ({
    label: bot.name,
    detail: bot.role,
    checked: bot.id === current.nextBotId,
    run: () => post({ type: "pickBot", botId: bot.id }),
  }));
  if (!items.length) items.push({ label: "Loading your team…", detail: "", checked: false, run: () => {} });
  openMenu(byId("bot-chip"), "Choose a bot", items, inThread ? "New chats use" : "Chat with");
}

byId("bot-chip").addEventListener("click", openBotMenu);

// ---- slash commands ----

const slashMenu = byId("slash-menu");
let slashItems: SlashCommand[] = [];
let slashActive = 0;

function slashOpen(): boolean {
  return !slashMenu.hidden;
}

function closeSlash(): void {
  if (!slashOpen()) return;
  slashMenu.hidden = true;
  slashMenu.replaceChildren();
  input.setAttribute("aria-expanded", "false");
  input.removeAttribute("aria-activedescendant");
}

function runSlash(command: SlashCommand): void {
  closeSlash();
  input.value = "";
  saveDraft();
  autoGrow();
  syncSendButton();
  if (command.id === "bot") openBotMenu();
  else {
    post({ type: "slash", id: command.id });
    input.focus();
  }
}

function renderSlash(): void {
  slashMenu.replaceChildren();
  slashItems.forEach((command, index) => {
    const li = el("li", "slash-item");
    li.id = `slash-${command.id}`;
    li.setAttribute("role", "option");
    li.setAttribute("aria-selected", String(index === slashActive));
    li.append(el("span", "slash-name", command.name), el("span", "slash-detail", command.detail));
    li.addEventListener("mousedown", (event) => {
      event.preventDefault();
      runSlash(command);
    });
    li.addEventListener("mousemove", () => {
      if (slashActive === index) return;
      slashActive = index;
      renderSlash();
    });
    slashMenu.appendChild(li);
  });
  const active = slashItems[slashActive];
  if (active) input.setAttribute("aria-activedescendant", `slash-${active.id}`);
  else input.removeAttribute("aria-activedescendant");
}

/** Opens, narrows or closes the menu to match what is typed. */
function syncSlash(): void {
  const query = slashQuery(input.value);
  const items = query === undefined ? [] : filterSlash(query);
  if (!items.length) return closeSlash();
  const activeId = slashItems[slashActive]?.id;
  slashItems = items;
  slashActive = Math.max(0, items.findIndex((command) => command.id === activeId));
  closeMenu(false);
  renderSlash();
  slashMenu.hidden = false;
  input.setAttribute("aria-expanded", "true");
  const composer = byId("composer").getBoundingClientRect();
  slashMenu.style.left = `${composer.left + 12}px`;
  slashMenu.style.right = `${window.innerWidth - composer.right + 12}px`;
  slashMenu.style.bottom = `${window.innerHeight - composer.top + 4}px`;
}

// Keep the caret in the composer so the button toggles the menu rather than blurring it shut.
byId("slash").addEventListener("mousedown", (event) => event.preventDefault());
byId("slash").addEventListener("click", () => {
  if (slashOpen()) {
    closeSlash();
    input.focus();
    return;
  }
  if (!input.value.startsWith("/")) input.value = `/${input.value.trimStart()}`;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);
  autoGrow();
  syncSlash();
  if (!slashOpen()) {
    input.value = "/";
    syncSlash();
  }
});

// ---- render ----

// ---- welcome ----

/** No conversation yet: an empty Chats list, or a new chat before the first message. */
function welcomeVisible(current: ChatViewState): boolean {
  if (current.mode === "home") return Boolean(current.home && !current.home.loading && !current.home.entries.length);
  return !current.threadId && !current.messages.length;
}

const welcome = document.getElementById("welcome");
welcome?.addEventListener("click", (event) => {
  const action = (event.target as HTMLElement).closest<HTMLElement>("[data-welcome]")?.dataset.welcome;
  if (action === "open") post({ type: "openAtomic" });
  if (action === "dismiss") {
    const card = byId("whats-new");
    post({ type: "dismissWhatsNew", version: card.dataset.version ?? "" });
    card.remove();
    input.focus();
  }
});

function render(next: ChatViewState): void {
  const previous = state;
  state = next;
  const home = next.mode === "home";
  const wasAtBottom = atBottom();
  byId("back").hidden = home || next.surface !== "view";
  byId("history-button").hidden = home;
  const title = home ? (next.home?.scope === "all" ? "All chats" : "Chats") : next.title;
  byId("title").textContent = title;
  byId("title").title = title;
  byId("synced").hidden = home || !next.syncedNotice;
  byId("notice").hidden = next.connected;
  byId("home").hidden = !home;
  byId("thread").hidden = home;
  const greet = welcomeVisible(next);
  if (welcome) welcome.hidden = !greet;
  if (home) {
    renderHome(next);
    pill.hidden = true;
  } else {
    if (previous?.mode !== "chat" || previous.threadId !== next.threadId) {
      stickToBottom = true;
      homeSignature = "";
    }
    byId("more").hidden = !next.hasMore;
    const intro = byId("intro");
    intro.hidden = next.messages.length > 0 || greet;
    byId("intro-title").textContent = next.threadId ? "No messages yet." : `New chat with ${next.botName}`;
    byId("intro-sub").textContent = next.threadId ? "" : "Attach files with + or just ask. The chat is saved in Atomic.";
    const grew = renderMessages(next.messages);
    const tailChanged = renderTail(next);
    if (grew || tailChanged) {
      if (stickToBottom || wasAtBottom) scrollToBottom();
      else if (grew) pill.hidden = false;
    }
  }
  renderComposer(next);
}

scroller.addEventListener("scroll", () => {
  stickToBottom = atBottom();
  if (stickToBottom) pill.hidden = true;
});
pill.addEventListener("click", () => {
  stickToBottom = true;
  scrollToBottom();
});

byId("composer").addEventListener("submit", (event) => {
  event.preventDefault();
  send();
});
input.addEventListener("keydown", (event) => {
  if (event.isComposing) return;
  if (slashOpen()) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      slashActive = (slashActive + (event.key === "ArrowDown" ? 1 : -1) + slashItems.length) % slashItems.length;
      renderSlash();
      return;
    }
    if ((event.key === "Enter" && !event.shiftKey) || event.key === "Tab") {
      event.preventDefault();
      const command = slashItems[slashActive];
      if (command) runSlash(command);
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSlash();
      return;
    }
  }
  if (event.key === "Escape" && state && botWorking(state)) {
    event.preventDefault();
    stop();
    return;
  }
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    send();
  }
});
input.addEventListener("input", () => {
  autoGrow();
  saveDraft();
  syncSendButton();
  syncSlash();
});
input.addEventListener("blur", () => closeSlash());
byId("back").addEventListener("click", () => post({ type: "back" }));
byId("history-button").addEventListener("click", () => post({ type: "history" }));
byId("new-chat").addEventListener("click", () => post({ type: "newChat" }));
byId("synced-open").addEventListener("click", () => post({ type: "openAtomic" }));
byId("synced-close").addEventListener("click", () => post({ type: "dismissNotice" }));
byId("scope").addEventListener("click", () => post({ type: "scope", scope: state?.home?.scope === "all" ? "workspace" : "all" }));
byId("notice-open").addEventListener("click", () => post({ type: "openAtomic" }));
byId("mic").addEventListener("click", () => post({ type: "dictate" }));
window.addEventListener("focus", () => post({ type: "focus" }));
setInterval(() => {
  if (state?.mode === "home") renderHome(state);
}, 30_000);

window.addEventListener("message", (event: MessageEvent) => {
  const data = event.data as { type?: string; state?: ChatViewState; text?: string; final?: boolean; texts?: unknown };
  if (data?.type === "state" && data.state) render(data.state);
  else if (data?.type === "image" && typeof (data as { id?: unknown }).id === "string" && typeof (data as { url?: unknown }).url === "string") {
    const { id, url } = data as unknown as { id: string; url: string };
    if (!url.startsWith("data:image/")) return;
    imageUrls.set(id, url);
    for (const img of document.querySelectorAll<HTMLImageElement>("img[data-image-id]")) if (img.dataset.imageId === id) img.src = url;
  } else if (data?.type === "imageFailed" && typeof (data as { id?: unknown }).id === "string") {
    const id = (data as unknown as { id: string }).id;
    for (const img of document.querySelectorAll<HTMLImageElement>("img[data-image-id]")) if (img.dataset.imageId === id) img.closest(".msg-image")?.classList.add("failed");
  }
  else if (data?.type === "restoreDraft" && Array.isArray(data.texts)) {
    input.value = restoredDraft(data.texts.filter((text): text is string => typeof text === "string"), input.value);
    autoGrow();
    saveDraft();
    syncSendButton();
    input.focus();
  }
  else if (data?.type === "transcript" && typeof data.text === "string") {
    if (dictationBase === undefined) dictationBase = input.value;
    // Replaces only the dictated part, so each partial revises the last.
    input.value = dictationText(dictationBase, data.text);
    autoGrow();
    saveDraft();
    syncSendButton();
    if (data.final) dictationBase = input.value;
  }
});

const saved = vscode.getState() as { draft?: unknown } | undefined;
if (typeof saved?.draft === "string") input.value = saved.draft;
autoGrow();
post({ type: "ready" });
input.focus();
