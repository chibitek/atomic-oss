import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

import { botStatus, StopUnsupported, type Bot, type OutgoingImage, type WaitStatus } from "./atomic";
import { isDefaultBot } from "./bot-match";
import {
  latestRequestTime,
  statusFromWait,
  toViewMessages,
  userCount,
  withPending,
  type AttachmentChip,
  type BotOption,
  type ChatStatus,
  type ChatViewState,
  type PendingSend,
  type ViewMessage,
} from "./chat-model";
import { defaultBotName } from "./commands";
import { errorText, openAtomic, type AtomicConnection } from "./connection";
import { CancellableDelay, runWaitLoop } from "./wait-retry";
import { historyEntries, isEditorSender, type HistoryScope } from "./history";
import { dataUrl, IMAGE_EXTENSIONS, imageMime, imageRefusal, MAX_IMAGE_BYTES } from "./images";
import { currentFolder, type EditorChats } from "./history-store";
import { safeHref } from "./markdown";
import { attachmentChip, composeMessage, threadTitle, type CodeSource } from "./message";
import { enqueue, holdsSends, nextQueued, queuedPreview, removeQueued, type Queued } from "./queue";
import type { SlashId } from "./slash";
import { chatBody } from "./webview-html";
import { dismissWhatsNew, welcomeHtml } from "./welcome-host";
import { Dictation, findSpeechHelper } from "./speech";
import { speechErrorText } from "./speech-model";
import { workspaceContext } from "./workspace";

export interface ChatTarget {
  botId: string;
  botName: string;
  threadId?: string;
  title?: string;
}

type FromWebview =
  | { type: "ready" }
  | { type: "focus" }
  | { type: "send"; text: string }
  | { type: "retry" }
  | { type: "openAtomic" }
  | { type: "back" }
  | { type: "newChat" }
  | { type: "openChat"; botId: string; threadId: string }
  | { type: "scope"; scope: HistoryScope }
  | { type: "pickBot"; botId: string }
  | { type: "attach"; kind: "file" | "selection" | "files" | "image" }
  | { type: "addImage"; name: string; mime: string; base64: string }
  | { type: "loadImage"; id: string }
  | { type: "detach"; id: string }
  | { type: "openLink"; href: string }
  | { type: "copy"; text: string }
  | { type: "dictate" }
  | { type: "stop" }
  | { type: "unqueue"; id: string }
  | { type: "history" }
  | { type: "slash"; id: SlashId }
  | { type: "dismissNotice" }
  | { type: "dismissWhatsNew"; version: string };

/** Where a chat renders: an editor tab or the Atomic view in the side bar. */
interface ChatHost {
  readonly surface: "view" | "panel";
  readonly webview: vscode.Webview;
  readonly visible: boolean;
  setTitle(title: string): void;
  reveal(): void;
  readonly onDidChangeVisibility: vscode.Event<unknown>;
  readonly onDidDispose: vscode.Event<void>;
  dispose(): void;
}

function panelHost(panel: vscode.WebviewPanel): ChatHost {
  return {
    surface: "panel",
    webview: panel.webview,
    get visible() { return panel.visible; },
    setTitle: (title) => { panel.title = title; },
    reveal: () => panel.reveal(),
    onDidChangeVisibility: panel.onDidChangeViewState,
    onDidDispose: panel.onDidDispose,
    dispose: () => panel.dispose(),
  };
}

function viewHost(view: vscode.WebviewView): ChatHost {
  return {
    surface: "view",
    webview: view.webview,
    get visible() { return view.visible; },
    setTitle: (title) => { view.description = title; },
    reveal: () => view.show(true),
    onDidChangeVisibility: view.onDidChangeVisibility,
    onDidDispose: view.onDidDispose,
    dispose: () => {},
  };
}

/** Code to send as a fenced block, or an image to send beside the text. */
interface Attachment {
  id: string;
  source?: CodeSource;
  image?: OutgoingImage;
  chip: Omit<AttachmentChip, "id">;
}

/** Thread images already fetched, by image id, as data URLs; kept small. */
const imageCache = new Map<string, string>();
const IMAGE_CACHE_LIMIT = 60;

function cacheImage(id: string, url: string): void {
  imageCache.delete(id);
  imageCache.set(id, url);
  while (imageCache.size > IMAGE_CACHE_LIMIT) imageCache.delete(imageCache.keys().next().value!);
}

const panels = new Map<string, ChatPanel>();
const keyOf = (botId: string, threadId?: string) => `${botId}:${threadId ?? "new"}`;
/** The chat Cmd+D dictates into: the one focused last. */
const focus: { chat?: ChatPanel } = {};


const WEBVIEW_ROOTS = ["media", "dist"];

function botOption(bot: Bot): BotOption {
  return { id: bot.id, name: bot.name, role: bot.chiefOfStaff && !bot.section ? "Chief of Staff" : bot.title?.trim() || "" };
}

function codeEditor(): vscode.TextEditor | undefined {
  // An editor-tab chat takes focus from the text editor, so fall back to the one beside it.
  return vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find((editor) => editor.document.uri.scheme !== "output");
}

export class ChatPanel implements vscode.Disposable {
  private readonly host: ChatHost;
  private state: ChatViewState;
  private lastPosted = "";
  private disposed = false;
  private waiting = false;
  /** Set when following the thread stopped on a permanent error or ran out of retries; cleared by Retry or a new thread. */
  private followStopped = false;
  private readonly waitDelay = new CancellableDelay();
  private pollTimer?: ReturnType<typeof setInterval>;
  private team: Bot[] = [];
  private attachments: Attachment[] = [];
  private queue: Queued<Attachment>[] = [];
  private pending?: PendingSend;
  private failedSend?: { text: string; attachments: Attachment[] };
  private dictation?: Dictation;
  private readonly disposables: vscode.Disposable[] = [];
  private readonly threadStarted = new vscode.EventEmitter<ChatTarget>();
  /** Fires when the first send creates this chat's Atomic thread. */
  readonly onDidStartThread = this.threadStarted.event;
  private readonly opened = new vscode.EventEmitter<ChatTarget | undefined>();
  /** Fires when the side bar view switches to a thread, or back to the Chats list (undefined). */
  readonly onDidOpen = this.opened.event;

  static get focused(): ChatPanel | undefined {
    return focus.chat;
  }

  /** Opens (or reveals) the chat for a bot's thread; no threadId starts a new one on first send. */
  static show(extensionUri: vscode.Uri, connection: AtomicConnection, history: EditorChats, target: ChatTarget, options: { watch?: boolean } = {}): ChatPanel {
    const existing = panels.get(keyOf(target.botId, target.threadId));
    if (existing) {
      existing.host.reveal();
      if (options.watch) existing.watch();
      return existing;
    }
    const webviewPanel = vscode.window.createWebviewPanel("atomic.chat", target.botName, vscode.ViewColumn.Beside, {
      enableScripts: true,
      retainContextWhenHidden: true,
      localResourceRoots: WEBVIEW_ROOTS.map((root) => vscode.Uri.joinPath(extensionUri, root)),
    });
    webviewPanel.iconPath = vscode.Uri.joinPath(extensionUri, "media", "icon.png");
    const panel = new ChatPanel(extensionUri, connection, history, panelHost(webviewPanel), target, "chat");
    if (options.watch) panel.watch();
    return panel;
  }

  /** The chat inside the Atomic side bar view; it switches between the Chats list and threads in place. */
  static inView(extensionUri: vscode.Uri, connection: AtomicConnection, history: EditorChats, view: vscode.WebviewView, target: ChatTarget | undefined): ChatPanel {
    view.webview.options = { enableScripts: true, localResourceRoots: WEBVIEW_ROOTS.map((root) => vscode.Uri.joinPath(extensionUri, root)) };
    const name = defaultBotName();
    return new ChatPanel(extensionUri, connection, history, viewHost(view), target ?? { botId: name, botName: name }, target ? "chat" : "home");
  }

  private constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connection: AtomicConnection,
    private readonly history: EditorChats,
    host: ChatHost,
    private target: ChatTarget,
    mode: "home" | "chat",
  ) {
    this.host = host;
    this.state = {
      surface: host.surface,
      mode,
      connected: connection.state.kind !== "not-connected",
      botId: target.botId,
      botName: target.botName,
      title: target.title ?? (target.threadId ? "Chat" : "New chat"),
      threadId: target.threadId,
      messages: [],
      status: "idle",
      hasMore: false,
      bots: [],
      nextBotId: history.nextBot() ?? target.botId,
      attachments: [],
      dictation: process.platform === "darwin",
      dictating: false,
      queued: [],
      stopping: false,
      syncedNotice: false,
      ...(mode === "home" ? { home: { scope: "workspace", entries: [], loading: true } } : {}),
    };
    this.host.webview.html = this.html();
    this.disposables.push(
      this.host.onDidDispose(() => this.dispose()),
      this.host.webview.onDidReceiveMessage((message: FromWebview) => void this.onMessage(message)),
      this.host.onDidChangeVisibility(() => this.syncPolling()),
      connection.onDidChange((state) => {
        this.update({ connected: state.kind !== "not-connected" });
        if (state.kind === "ready") void this.refresh();
      }),
      history.onDidChange(() => {
        if (this.state.mode === "home") void this.refreshHome();
      }),
    );
    this.register();
    this.syncPolling();
    void this.refresh();
  }

  private register(): void {
    this.unregister();
    if (this.host.surface === "panel") panels.set(keyOf(this.target.botId, this.target.threadId), this);
  }

  private unregister(): void {
    for (const [key, panel] of panels) if (panel === this) panels.delete(key);
  }

  /** Points this chat at another thread, or a new chat with a bot (the side bar view). */
  retarget(target: ChatTarget): void {
    this.stopDictation();
    this.followStopped = false;
    this.target = target;
    this.pending = undefined;
    this.failedSend = undefined;
    this.queue = [];
    this.update({
      mode: "chat",
      botId: target.botId,
      botName: target.botName,
      title: target.title ?? (target.threadId ? "Chat" : "New chat"),
      threadId: target.threadId,
      messages: [],
      status: "idle",
      error: undefined,
      retry: undefined,
      hasMore: false,
      home: undefined,
      queued: [],
      workingSince: undefined,
      stopping: false,
      stopNote: undefined,
      syncedNotice: false,
    });
    this.register();
    this.syncPolling();
    this.opened.fire(target.threadId ? target : undefined);
    if (target.threadId) {
      void this.noticeOnce(target.threadId);
      void this.reload();
    }
  }

  /** "Synced with Atomic", the first time this editor opens the chat. */
  private async noticeOnce(threadId: string): Promise<void> {
    if (await this.history.firstOpen(threadId) && this.target.threadId === threadId) this.update({ syncedNotice: true });
  }

  /** Starts a new chat with this chat's bot. */
  private clearChat(): void {
    this.retarget({ botId: this.target.botId, botName: this.state.botName });
    this.host.reveal();
  }

  /** Starts a new chat with the bot new chats use. */
  newChat(): void {
    const bot = this.team.find((candidate) => candidate.id === this.state.nextBotId);
    this.retarget(bot ? { botId: bot.id, botName: bot.name } : { botId: this.state.nextBotId, botName: this.state.botName });
    this.host.reveal();
  }

  /** The side bar's Chats list. */
  showHome(): void {
    if (this.host.surface !== "view") return;
    this.stopDictation();
    this.unregister();
    this.update({ mode: "home", home: { scope: this.state.home?.scope ?? "workspace", entries: this.state.home?.entries ?? [], loading: true }, error: undefined, retry: undefined });
    this.syncPolling();
    this.opened.fire(undefined);
    void this.refreshHome();
  }

  toggleDictation(): void {
    if (this.dictation) {
      this.dictation.finish();
      return;
    }
    if (process.platform !== "darwin") {
      this.update({ dictationNote: speechErrorText("unsupported-platform") });
      return;
    }
    const bundle = findSpeechHelper(this.connection.entryPaths());
    if (!bundle) {
      this.update({ dictationNote: speechErrorText("no-helper") });
      return;
    }
    this.update({ dictating: true, dictationNote: undefined });
    const session = Dictation.start(bundle, {
      onTranscript: (transcript) => void this.host.webview.postMessage({ type: "transcript", text: transcript.text, final: transcript.final }),
      onEnd: (reason) => {
        if (this.dictation === session) this.dictation = undefined;
        this.update({ dictating: false, ...(reason ? { dictationNote: speechErrorText(reason) } : {}) });
      },
    });
    this.dictation = session;
  }

  private stopDictation(): void {
    this.dictation?.stop();
    this.dictation = undefined;
  }

  private panelTitle(): string {
    if (this.state.mode === "home") return "";
    return this.host.surface === "view" ? this.state.botName : `${this.state.botName}: ${this.state.title}`;
  }

  private post(): void {
    if (this.disposed) return;
    const json = JSON.stringify(this.state);
    if (json === this.lastPosted) return;
    this.lastPosted = json;
    this.host.setTitle(this.panelTitle());
    void this.host.webview.postMessage({ type: "state", state: this.state });
  }

  private update(patch: Partial<ChatViewState>): void {
    this.state = { ...this.state, ...patch };
    this.post();
  }

  private async onMessage(message: FromWebview): Promise<void> {
    switch (message.type) {
      case "ready":
        this.lastPosted = "";
        this.post();
        for (const attachment of this.attachments) this.postImage(attachment);
        return;
      case "addImage":
        if (typeof message.name !== "string" || typeof message.mime !== "string" || typeof message.base64 !== "string") return;
        this.addImage(message.name, message.mime, message.base64);
        return;
      case "loadImage":
        if (typeof message.id === "string") await this.loadImage(message.id);
        return;
      case "focus":
        focus.chat = this;
        return;
      case "openAtomic":
        return openAtomic();
      case "retry":
        if (this.state.retry === "send" && this.failedSend) {
          const failed = this.failedSend;
          this.attachments = failed.attachments;
          return this.send(failed.text);
        }
        this.followStopped = false;
        return this.refresh();
      case "back":
        return this.showHome();
      case "newChat":
        return this.newChat();
      case "openChat": {
        if (typeof message.botId !== "string" || typeof message.threadId !== "string") return;
        const entry = this.state.home?.entries.find((candidate) => candidate.threadId === message.threadId && candidate.botId === message.botId);
        if (entry) this.retarget({ botId: entry.botId, botName: entry.botName, threadId: entry.threadId, title: entry.title });
        return;
      }
      case "scope":
        if (message.scope !== "workspace" && message.scope !== "all") return;
        this.update({ home: { ...(this.state.home ?? { entries: [], loading: true }), scope: message.scope } });
        return this.refreshHome();
      case "pickBot":
        return this.pickBot(message.botId);
      case "attach":
        return this.attach(message.kind);
      case "detach":
        this.attachments = this.attachments.filter((attachment) => attachment.id !== message.id);
        this.syncAttachments();
        return;
      case "openLink": {
        const href = typeof message.href === "string" ? safeHref(message.href) : undefined;
        if (href) await vscode.env.openExternal(vscode.Uri.parse(href, true));
        return;
      }
      case "copy":
        if (typeof message.text === "string") await vscode.env.clipboard.writeText(message.text);
        return;
      case "dictate":
        focus.chat = this;
        return this.toggleDictation();
      case "send":
        if (typeof message.text !== "string") return;
        this.stopDictation();
        return this.send(message.text.trim());
      case "stop":
        return this.stop();
      case "unqueue":
        this.queue = removeQueued(this.queue, message.id);
        this.syncQueue();
        return;
      case "history":
        if (this.host.surface === "view") return this.showHome();
        await vscode.commands.executeCommand("atomic.sidebar.history");
        return;
      case "slash":
        if (message.id === "new") return this.newChat();
        if (message.id === "clear") return this.clearChat();
        if (message.id === "atomic") return openAtomic();
        return;
      case "dismissNotice":
        this.update({ syncedNotice: false });
        return;
      case "dismissWhatsNew":
        if (typeof message.version === "string") await dismissWhatsNew(message.version);
        return;
    }
  }

  private syncQueue(): void {
    this.update({ queued: this.queue.map((item) => ({ id: item.id, preview: queuedPreview(item.text, item.attachments.map((attachment) => attachment.chip.label)) })) });
  }

  private async stop(): Promise<void> {
    const threadId = this.target.threadId;
    const api = this.connection.api;
    if (!threadId || !api || this.state.stopping) return;
    this.update({ stopping: true, stopNote: undefined });
    try {
      const stopped = await api.stopThread(this.target.botId, threadId);
      if (this.target.threadId !== threadId) return;
      if (!stopped.wasWorking || !this.waiting) {
        this.update({ stopping: false });
        void this.reload();
      }
    } catch (error) {
      if (this.target.threadId !== threadId) return;
      this.update({ stopping: false, stopNote: error instanceof StopUnsupported ? error.message : errorText(error) });
    }
  }

  /** A turn ended: send the next queued message, or hand the queue back to the composer when it was stopped. */
  private afterTurn(ended: WaitStatus): void {
    this.update({ stopping: false });
    if (ended === "interrupted") {
      if (!this.queue.length) return;
      const texts = this.queue.map((item) => item.text);
      const held = this.queue.flatMap((item) => item.attachments);
      this.queue = [];
      this.syncQueue();
      for (const attachment of held) {
        if (!this.attachments.some((existing) => existing.chip.detail === attachment.chip.detail)) this.attachments = [...this.attachments, attachment];
      }
      this.syncAttachments();
      void this.host.webview.postMessage({ type: "restoreDraft", texts });
      return;
    }
    const { next, rest } = nextQueued(this.queue, statusFromWait(ended));
    if (!next) return;
    this.queue = rest;
    this.syncQueue();
    void this.send(next.text, next.attachments);
  }

  private async pickBot(botId: string): Promise<void> {
    const bot = this.team.find((candidate) => candidate.id === botId);
    if (!bot) return;
    await this.history.setNextBot(bot.id);
    if (!this.target.threadId) {
      this.target = { botId: bot.id, botName: bot.name };
      this.update({ nextBotId: bot.id, botId: bot.id, botName: bot.name });
    } else {
      this.update({ nextBotId: bot.id });
    }
  }

  private syncAttachments(): void {
    this.update({ attachments: this.attachments.map((attachment) => ({ id: attachment.id, ...attachment.chip })) });
  }

  private postImage(attachment: Attachment): void {
    if (attachment.image) void this.host.webview.postMessage({ type: "image", id: attachment.id, url: dataUrl(attachment.image.mime, attachment.image.base64) });
  }

  private addImage(name: string, mime: string, base64: string): void {
    const type = imageMime(mime) ?? imageMime(name);
    const size = Math.floor((base64.length * 3) / 4) - (base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0);
    const count = this.attachments.filter((attachment) => attachment.image).length;
    const refusal = imageRefusal({ name, mime: type ?? mime, size }, count);
    if (refusal || !type) {
      this.update({ attachNote: refusal ?? `${name} is not a PNG, JPEG, GIF or WebP image.` });
      return;
    }
    const label = name.trim() || "Pasted image";
    const attachment: Attachment = { id: randomBytes(6).toString("hex"), image: { name: label, mime: type, base64 }, chip: { label, detail: `${label} (${Math.max(1, Math.round(size / 1024))} KB)`, image: true } };
    this.attachments = [...this.attachments, attachment];
    this.update({ attachNote: undefined });
    this.syncAttachments();
    this.postImage(attachment);
  }

  /** A transcript image, from the cache or read from Atomic once. */
  private async loadImage(id: string): Promise<void> {
    const post = (url: string) => void this.host.webview.postMessage({ type: "image", id, url });
    const cached = imageCache.get(id);
    if (cached) return post(cached);
    const threadId = this.target.threadId;
    const api = this.connection.api;
    if (!threadId || !api || !/^[\w.-]+$/.test(id)) return;
    try {
      const image = await api.readImage(threadId, id);
      const url = dataUrl(image.mime, image.base64);
      cacheImage(id, url);
      post(url);
    } catch {
      void this.host.webview.postMessage({ type: "imageFailed", id });
    }
  }

  private addAttachment(source: CodeSource): void {
    const chip = attachmentChip(source);
    if (this.attachments.some((attachment) => attachment.chip.detail === chip.detail)) return;
    this.attachments = [...this.attachments, { id: randomBytes(6).toString("hex"), source, chip }];
    this.syncAttachments();
  }

  private async attach(kind: "file" | "selection" | "files" | "image"): Promise<void> {
    if (kind === "image") {
      const uris = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach", filters: { Images: IMAGE_EXTENSIONS }, defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri });
      for (const uri of uris ?? []) {
        const name = uri.path.split("/").pop() ?? "image";
        const stat = await vscode.workspace.fs.stat(uri).then((value) => value, () => undefined);
        if (stat && stat.size > MAX_IMAGE_BYTES) {
          this.update({ attachNote: imageRefusal({ name, mime: imageMime(name) ?? "", size: stat.size }, 0) });
          continue;
        }
        const bytes = await vscode.workspace.fs.readFile(uri).then((value) => value, () => undefined);
        if (bytes) this.addImage(name, imageMime(name) ?? "", Buffer.from(bytes).toString("base64"));
      }
      return;
    }
    if (kind === "files") {
      const uris = await vscode.window.showOpenDialog({ canSelectMany: true, openLabel: "Attach", defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri });
      for (const uri of uris ?? []) {
        try {
          const document = await vscode.workspace.openTextDocument(uri);
          this.addAttachment({ path: vscode.workspace.asRelativePath(uri, false), languageId: document.languageId, code: document.getText() });
        } catch {
          void vscode.window.showWarningMessage(`Atomic: ${vscode.workspace.asRelativePath(uri, false)} is not a text file, so it can't be attached.`);
        }
      }
      return;
    }
    const editor = codeEditor();
    if (!editor) {
      void vscode.window.showInformationMessage("Open a file in the editor to attach it.");
      return;
    }
    const document = editor.document;
    const path = vscode.workspace.asRelativePath(document.uri, false);
    if (kind === "file") {
      this.addAttachment({ path, languageId: document.languageId, code: document.getText() });
      return;
    }
    const selection = editor.selection;
    if (selection.isEmpty) {
      void vscode.window.showInformationMessage("Select some code in the editor first.");
      return;
    }
    const endLine = selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line - 1 : selection.end.line;
    const range = new vscode.Range(selection.start.line, 0, endLine, document.lineAt(endLine).range.end.character);
    this.addAttachment({ path, languageId: document.languageId, code: document.getText(range), startLine: selection.start.line + 1, endLine: endLine + 1 });
  }

  /** Sends what is in the composer (or a queued message); while the bot works, it waits in the queue instead. */
  private async send(text: string, queued?: Attachment[]): Promise<void> {
    const attachments = queued ?? this.attachments;
    if (!text && !attachments.length) return;
    if (!queued && this.state.mode === "chat" && holdsSends(this.state.status, Boolean(this.target.threadId))) {
      this.queue = enqueue(this.queue, { id: randomBytes(6).toString("hex"), text, attachments });
      this.attachments = [];
      this.syncAttachments();
      this.syncQueue();
      return;
    }
    if (this.state.mode === "home") {
      const bot = this.team.find((candidate) => candidate.id === this.state.nextBotId);
      this.retarget(bot ? { botId: bot.id, botName: bot.name } : { botId: this.state.nextBotId, botName: this.state.botName });
    }
    const threadId = this.target.threadId;
    const sources = attachments.flatMap((attachment) => (attachment.source ? [attachment.source] : []));
    const images = attachments.flatMap((attachment) => (attachment.image ? [attachment.image] : []));
    const body = composeMessage(text, sources, threadId ? undefined : workspaceContext(codeEditor()?.document.uri));
    const title = threadTitle(text || `${images.length && !sources.length ? "Look at" : "Review"} ${attachments.map((attachment) => attachment.chip.label).join(", ")}`);
    const shown = attachments.flatMap((attachment) => (attachment.image ? [{ id: attachment.id, name: attachment.image.name, mime: attachment.image.mime }] : []));
    const message: ViewMessage = { id: `pending-${Date.now()}`, role: "you", author: "You", text: body, markdown: true, pending: true, ...(shown.length ? { images: shown } : {}) };
    for (const attachment of attachments) if (attachment.image) cacheImage(attachment.id, dataUrl(attachment.image.mime, attachment.image.base64));
    const settled = this.state.messages.filter((entry) => !entry.pending);
    this.pending = { message, userCountBefore: userCount(settled) };
    this.failedSend = undefined;
    if (!queued) this.attachments = [];
    this.update({
      messages: [...settled, message],
      status: "working",
      workingSince: Date.now(),
      error: undefined,
      retry: undefined,
      stopNote: undefined,
      ...(queued ? {} : { attachments: [], dictationNote: undefined, attachNote: undefined }),
      ...(threadId ? {} : { title }),
    });
    const fail = (error: string) => {
      this.pending = undefined;
      this.failedSend = { text, attachments };
      this.update({ messages: settled, status: "failed", error, retry: "send" });
    };
    const api = await this.connection.requireApi();
    if (!api) return fail("Atomic is not connected.");
    try {
      if (threadId) {
        await api.sendToThread(this.target.botId, threadId, body, images);
      } else {
        const started = await api.startThread(this.target.botId, body, title, images);
        this.target = { botId: started.botId, botName: started.botName, threadId: started.threadId, title };
        this.followStopped = false;
        this.register();
        this.update({ threadId: started.threadId, botId: started.botId, botName: started.botName });
        await this.history.remember({ botId: started.botId, threadId: started.threadId, title });
        void this.noticeOnce(started.threadId);
        this.threadStarted.fire(this.target);
        this.opened.fire(this.target);
        void vscode.commands.executeCommand("atomic.refresh");
      }
      this.followStopped = false;
      this.watch();
    } catch (error) {
      fail(errorText(error));
    }
  }

  private async refresh(): Promise<void> {
    await this.loadTeam();
    if (this.state.mode === "home") await this.refreshHome(false);
    else await this.reload();
  }

  private async loadTeam(): Promise<Bot[]> {
    const api = this.connection.api;
    if (!api) return this.team;
    try {
      this.team = await api.listBots();
    } catch (error) {
      if (this.state.mode === "home") this.update({ error: errorText(error), retry: "reload" });
      return this.team;
    }
    const wanted = defaultBotName();
    const fallback = this.team.find((bot) => isDefaultBot(bot, wanted, this.team)) ?? this.team[0];
    const nextBot = this.team.find((bot) => bot.id === this.state.nextBotId) ?? fallback;
    const patch: Partial<ChatViewState> = { bots: this.team.map(botOption), nextBotId: nextBot?.id ?? this.state.nextBotId };
    if (!this.target.threadId && nextBot && !this.team.some((bot) => bot.id === this.target.botId)) {
      // A placeholder target (the setting's name before the team loaded) becomes the real bot.
      this.target = { botId: nextBot.id, botName: nextBot.name };
      Object.assign(patch, { botId: nextBot.id, botName: nextBot.name });
    }
    this.update(patch);
    return this.team;
  }

  private async refreshHome(reloadTeam = true): Promise<void> {
    if (this.state.mode !== "home" || !this.state.home) return;
    const team = reloadTeam ? await this.loadTeam() : this.team;
    if (this.state.mode !== "home" || !this.state.home) return;
    const entries = historyEntries(this.history.records(), team, { scope: this.state.home.scope, folder: currentFolder() });
    this.update({ home: { ...this.state.home, entries, loading: false } });
  }

  async reload(): Promise<void> {
    if (this.disposed) return;
    const api = this.connection.api;
    if (!api || !this.target.threadId || this.state.mode !== "chat") return;
    const threadId = this.target.threadId;
    try {
      const page = await api.readThread(this.target.botId, threadId);
      if (this.target.threadId !== threadId || this.state.mode !== "chat") return;
      const thread = page.bot?.tasks.find((task) => task.taskId === threadId);
      const title = thread?.title?.trim() || this.state.title;
      const busy = thread ? botStatus({ busy: Boolean(thread.busy), activity: thread.activity }) : page.bot ? botStatus(page.bot) : "idle";
      const current = this.state.status;
      const status: ChatStatus = this.waiting
        ? current === "needs-person" ? "needs-person" : "working"
        : busy === "waiting" ? "needs-person" : busy === "working" ? "working" : current === "failed" || current === "stalled" ? current : "idle";
      const firstUser = page.messages.find((message) => message.role === "user");
      if (firstUser && isEditorSender(firstUser as { sender?: unknown; from?: unknown }) && !this.history.has(threadId)) {
        void this.history.remember({ botId: this.target.botId, threadId, title });
      }
      const merged = withPending(toViewMessages(page.messages, this.target.botName), this.pending);
      this.pending = merged.pending;
      const keepSendError = this.state.retry === "send";
      const keepShown = keepSendError || this.followStopped;
      const shown = keepShown ? current : status;
      this.update({
        messages: merged.messages,
        hasMore: page.hasMore,
        title,
        status: shown,
        workingSince: shown !== "working" ? undefined : this.pending ? this.state.workingSince : latestRequestTime(page.messages) ?? this.state.workingSince,
        ...(keepShown ? {} : { error: undefined, retry: undefined }),
      });
      if (!this.waiting && (busy === "working" || busy === "waiting")) this.watch();
    } catch (error) {
      this.update({ error: errorText(error), retry: "reload" });
    }
  }

  /** Follows the bot until it settles: wait_thread in slices, re-reading the thread as it goes. */
  watch(): void {
    if (this.disposed || this.waiting || this.followStopped || !this.target.threadId) return;
    this.waiting = true;
    const threadId = this.target.threadId;
    void this.waitLoop().catch(() => undefined).then((ended) => {
      this.waiting = false;
      if (this.disposed) return;
      if (ended && this.target.threadId === threadId) this.afterTurn(ended);
      void this.reload();
    });
  }

  // The loop itself lives in wait-retry.ts (runWaitLoop): permanent errors stop
  // following at once, transient errors back off and give up after a bounded
  // number of tries, and dispose cancels a pending delay.
  /** The status the turn ended with; undefined when the chat moved on, closed, or stopped following. */
  private waitLoop(): Promise<WaitStatus | undefined> {
    const threadId = this.target.threadId!;
    return runWaitLoop({
      disposed: () => this.disposed,
      onThread: (id) => this.target.threadId === id,
      api: () => this.connection.api,
      reload: () => this.reload(),
      status: (status) => this.update({ status: statusFromWait(status), error: undefined, retry: undefined }),
      transientError: (error) => this.update({ error: errorText(error), retry: "reload" }),
      gaveUp: (error) => {
        this.followStopped = true;
        this.update({ status: "failed", error: errorText(error), retry: "reload" });
      },
      delay: this.waitDelay,
    }, this.target.botId, threadId);
  }

  /** While visible and not following a reply: re-read the thread, or the Chats list's live status. */
  private syncPolling(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = undefined;
    if (!this.host.visible || this.disposed) {
      this.stopDictation();
      return;
    }
    const home = this.state.mode === "home";
    this.pollTimer = setInterval(() => {
      if (this.state.mode === "home") void this.refreshHome();
      else if (!this.waiting) void this.reload();
    }, home ? 5_000 : 15_000);
  }

  private html(): string {
    const webview = this.host.webview;
    const nonce = randomBytes(16).toString("base64");
    const script = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview.js"));
    const style = webview.asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "media", "chat.css"));
    const csp = [
      "default-src 'none'",
      `style-src ${webview.cspSource}`,
      `script-src 'nonce-${nonce}'`,
      `img-src ${webview.cspSource} data:`,
      `font-src ${webview.cspSource}`,
    ].join("; ");
    return `<!DOCTYPE html>
<html lang="${vscode.env.language}">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${style}">
<title>Atomic</title>
</head>
<body class="surface-${this.host.surface}">
${chatBody(welcomeHtml())}
<script nonce="${nonce}" src="${script}"></script>
</body>
</html>`;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.waitDelay.cancel();
    this.stopDictation();
    if (focus.chat === this) focus.chat = undefined;
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.unregister();
    for (const disposable of this.disposables) disposable.dispose();
    this.threadStarted.dispose();
    this.opened.dispose();
    this.host.dispose();
  }
}

export function disposeAllChats(): void {
  for (const panel of panels.values()) panel.dispose();
}
