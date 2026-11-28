import * as vscode from "vscode";

import { botStatus, recentThreads, type Bot, type Thread } from "./atomic";
import { errorText, type AtomicConnection } from "./connection";

export type TeamNode =
  | { kind: "bot"; bot: Bot }
  | { kind: "thread"; bot: Bot; thread: Thread }
  | { kind: "notice"; label: string; detail?: string; command?: vscode.Command };

const STATUS_LABEL = { working: "working", waiting: "waiting on you", idle: "idle" } as const;
const STATUS_ICON = {
  working: new vscode.ThemeIcon("sync~spin"),
  waiting: new vscode.ThemeIcon("bell-dot", new vscode.ThemeColor("charts.yellow")),
  idle: new vscode.ThemeIcon("circle-outline"),
} as const;

export class TeamTree implements vscode.TreeDataProvider<TeamNode>, vscode.Disposable {
  private bots: Bot[] = [];
  private error?: string;
  private loaded = false;
  private readonly changed = new vscode.EventEmitter<TeamNode | undefined>();
  readonly onDidChangeTreeData = this.changed.event;
  private timer?: ReturnType<typeof setInterval>;
  private view?: vscode.TreeView<TeamNode>;
  private loading?: Promise<void>;

  constructor(private readonly connection: AtomicConnection) {}

  attach(view: vscode.TreeView<TeamNode>): vscode.Disposable[] {
    this.view = view;
    const sync = () => {
      if (view.visible && !this.timer) {
        void this.refresh();
        this.timer = setInterval(() => void this.refresh(), 30_000);
      } else if (!view.visible && this.timer) {
        clearInterval(this.timer);
        this.timer = undefined;
      }
    };
    sync();
    return [
      view.onDidChangeVisibility(sync),
      this.connection.onDidChange((state) => {
        if (state.kind === "ready" || state.kind === "not-connected") void this.refresh();
      }),
    ];
  }

  get team(): Bot[] {
    return this.bots;
  }

  refresh(): Promise<void> {
    this.loading ??= this.load().finally(() => {
      this.loading = undefined;
    });
    return this.loading;
  }

  private async load(): Promise<void> {
    const api = this.connection.api;
    if (!api) {
      this.bots = [];
      this.error = undefined;
      this.loaded = true;
      this.changed.fire(undefined);
      return;
    }
    try {
      this.bots = await api.listBots();
      this.error = undefined;
    } catch (error) {
      this.error = errorText(error);
    }
    this.loaded = true;
    const waiting = this.bots.filter((bot) => botStatus(bot) === "waiting").length;
    if (this.view) this.view.badge = waiting ? { value: waiting, tooltip: `${waiting} waiting on you in Atomic` } : undefined;
    this.changed.fire(undefined);
  }

  getTreeItem(node: TeamNode): vscode.TreeItem {
    if (node.kind === "notice") {
      const item = new vscode.TreeItem(node.label, vscode.TreeItemCollapsibleState.None);
      item.description = node.detail;
      item.tooltip = node.detail ? `${node.label}\n${node.detail}` : node.label;
      item.command = node.command;
      item.iconPath = new vscode.ThemeIcon(node.command ? "link-external" : "info");
      return item;
    }
    if (node.kind === "bot") {
      const status = botStatus(node.bot);
      const item = new vscode.TreeItem(node.bot.name, node.bot.tasks.length ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.None);
      item.id = `bot:${node.bot.id}`;
      item.contextValue = "bot";
      item.description = [node.bot.chiefOfStaff && !node.bot.section ? "Chief of Staff" : node.bot.title, STATUS_LABEL[status]].filter(Boolean).join(" · ");
      item.tooltip = new vscode.MarkdownString().appendText(`${node.bot.name}${node.bot.title ? ` (${node.bot.title})` : ""}\n${node.bot.description ?? ""}\nStatus: ${STATUS_LABEL[status]}`);
      item.iconPath = node.bot.chiefOfStaff && !node.bot.section ? new vscode.ThemeIcon(status === "idle" ? "star-full" : STATUS_ICON[status].id, STATUS_ICON[status].color) : STATUS_ICON[status];
      item.command = { command: "atomic.openItem", title: "Open Chat", arguments: [node] };
      return item;
    }
    const status = botStatus({ busy: Boolean(node.thread.busy), activity: node.thread.activity });
    const item = new vscode.TreeItem(node.thread.title?.trim() || "Untitled thread", vscode.TreeItemCollapsibleState.None);
    item.id = `thread:${node.bot.id}:${node.thread.taskId}`;
    item.contextValue = "thread";
    item.description = [node.thread.active ? "current" : "", status === "idle" ? "" : STATUS_LABEL[status]].filter(Boolean).join(" · ");
    item.iconPath = status === "idle" ? new vscode.ThemeIcon("comment") : STATUS_ICON[status];
    item.command = { command: "atomic.openItem", title: "Open Chat", arguments: [node] };
    return item;
  }

  getChildren(node?: TeamNode): TeamNode[] {
    if (node?.kind === "bot") return recentThreads(node.bot).map((thread) => ({ kind: "thread", bot: node.bot, thread }));
    if (node) return [];
    const state = this.connection.state;
    if (state.kind === "not-connected") return [];
    if (this.error) {
      return [
        { kind: "notice", label: "Could not reach Atomic", detail: this.error },
        { kind: "notice", label: "Open Atomic", command: { command: "atomic.openAtomic", title: "Open Atomic" } },
      ];
    }
    if (!this.loaded || (state.kind !== "ready" && !this.bots.length)) return [{ kind: "notice", label: "Connecting to Atomic…" }];
    if (!this.bots.length) return [{ kind: "notice", label: "No bots yet", detail: "Create one in Atomic" }];
    return this.bots.map((bot) => ({ kind: "bot", bot }));
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.changed.dispose();
  }
}
