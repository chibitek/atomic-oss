import * as vscode from "vscode";

import { ChatPanel, type ChatTarget } from "./chat";
import type { AtomicConnection } from "./connection";
import type { EditorChats } from "./history-store";

export const SIDEBAR_VIEW_ID = "atomic.chatView";

const THREAD_KEY = "atomic.sidebarThread";

/** The Atomic icon beside Codex and Claude Code. Editor chats are their own
 * Atomic threads, never a continuation of a bot's main chat in the app: the
 * view reopens this workspace's last editor thread, or shows the Chats list
 * with a composer that starts a new one with Chibi (or atomic.defaultBot).
 * Every thread is still saved in Atomic. */
export class AtomicSidebar implements vscode.WebviewViewProvider, vscode.Disposable {
  chat?: ChatPanel;
  private queued?: (chat: ChatPanel) => void;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly state: vscode.Memento,
    private readonly extensionUri: vscode.Uri,
    private readonly connection: AtomicConnection,
    private readonly history: EditorChats,
  ) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    const saved = this.state.get<ChatTarget>(THREAD_KEY);
    const target = saved?.threadId ? saved : undefined;
    const chat = ChatPanel.inView(this.extensionUri, this.connection, this.history, view, target);
    this.chat = chat;
    chat.onDidOpen((opened) => {
      if (opened?.threadId) void this.state.update(THREAD_KEY, opened);
    });
    view.onDidDispose(() => {
      if (this.chat === chat) this.chat = undefined;
    });
    if (target) {
      // Threads saved by 0.1.x were editor chats too; list them.
      void this.history.remember({ botId: target.botId, threadId: target.threadId!, title: target.title });
      void this.verify(target);
    }
    const queued = this.queued;
    this.queued = undefined;
    queued?.(chat);
  }

  /** Falls back to the Chats list when the saved thread was deleted in Atomic. */
  private async verify(target: ChatTarget): Promise<void> {
    const api = this.connection.api;
    if (!api || this.connection.state.kind !== "ready") {
      const once = this.connection.onDidChange((state) => {
        if (state.kind !== "ready") return;
        once.dispose();
        void this.verify(target);
      });
      this.disposables.push(once);
      return;
    }
    try {
      const bots = await api.listBots();
      const exists = bots.some((bot) => bot.id === target.botId && bot.tasks.some((task) => task.taskId === target.threadId));
      if (!exists) {
        await this.state.update(THREAD_KEY, undefined);
        this.chat?.showHome();
      }
    } catch {
      // keep the thread; the chat shows the read error with Retry
    }
  }

  private withChat(action: (chat: ChatPanel) => void): void {
    if (this.chat) action(this.chat);
    else this.queued = action;
    void vscode.commands.executeCommand(`${SIDEBAR_VIEW_ID}.focus`);
  }

  newChat(): void {
    this.withChat((chat) => chat.newChat());
  }

  showHistory(): void {
    this.withChat((chat) => chat.showHome());
  }

  dispose(): void {
    for (const disposable of this.disposables) disposable.dispose();
  }
}
