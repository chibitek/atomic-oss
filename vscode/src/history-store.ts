import * as vscode from "vscode";

import { rememberChat, type EditorChatRecord } from "./history";

const RECORDS_KEY = "atomic.editorChats";
const NEXT_BOT_KEY = "atomic.nextBot";
const NOTICED_KEY = "atomic.syncedNoticeShown";
const MAX_NOTICED = 500;

/** The window's workspace, as history records it: the .code-workspace file, else the first folder. */
export function currentFolder(): string | undefined {
  const file = vscode.workspace.workspaceFile;
  if (file && file.scheme === "file") return file.fsPath;
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}

/** Editor chats across every window, in globalState so any workspace can list them. */
export class EditorChats {
  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  constructor(private readonly state: vscode.Memento) {}

  records(): EditorChatRecord[] {
    const value = this.state.get<unknown>(RECORDS_KEY);
    return Array.isArray(value) ? value.filter((entry): entry is EditorChatRecord => Boolean(entry && typeof entry.threadId === "string" && typeof entry.botId === "string")) : [];
  }

  async remember(record: Omit<EditorChatRecord, "folder" | "createdAt"> & { folder?: string; createdAt?: number }): Promise<void> {
    const known = this.records().some((entry) => entry.threadId === record.threadId && (record.title === undefined || entry.title === record.title));
    if (known) return;
    const folder = record.folder ?? currentFolder();
    await this.state.update(RECORDS_KEY, rememberChat(this.records(), { ...record, ...(folder ? { folder } : {}), createdAt: record.createdAt ?? Date.now() }));
    this.changed.fire();
  }

  has(threadId: string): boolean {
    return this.records().some((entry) => entry.threadId === threadId);
  }

  /** Records that this chat showed "Synced with Atomic"; true only the first time. */
  async firstOpen(threadId: string): Promise<boolean> {
    const value = this.state.get<unknown>(NOTICED_KEY);
    const shown = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
    if (shown.includes(threadId)) return false;
    await this.state.update(NOTICED_KEY, [threadId, ...shown].slice(0, MAX_NOTICED));
    return true;
  }

  nextBot(): string | undefined {
    return this.state.get<string>(NEXT_BOT_KEY);
  }

  async setNextBot(botId: string): Promise<void> {
    await this.state.update(NEXT_BOT_KEY, botId);
  }

  dispose(): void {
    this.changed.dispose();
  }
}
