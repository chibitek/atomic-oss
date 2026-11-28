import * as vscode from "vscode";

import { ChatPanel, disposeAllChats } from "./chat";
import { registerParticipant } from "./participant";
import { AtomicSidebar, SIDEBAR_VIEW_ID } from "./sidebar";
import { isTurnMetadata } from "./participant-model";
import { Commands } from "./commands";
import { AtomicConnection, openAtomic } from "./connection";
import { EditorChats } from "./history-store";
import { TeamTree, type TeamNode } from "./tree";
import { initWelcome } from "./welcome-host";

export function activate(context: vscode.ExtensionContext): void {
  initWelcome(context.globalState);
  const output = vscode.window.createOutputChannel("Atomic");
  const connection = new AtomicConnection(output);
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 50);
  status.command = "workbench.view.extension.atomic";
  const showStatus = () => {
    const state = connection.state;
    status.text = state.kind === "ready" ? "$(hubot) Atomic" : state.kind === "not-connected" ? "$(debug-disconnect) Atomic" : "$(sync~spin) Atomic";
    status.tooltip = state.kind === "not-connected" ? state.reason : state.kind === "ready" ? `Connected to Atomic from ${connection.host.label}` : "Connecting to Atomic…";
    status.show();
  };
  context.subscriptions.push(
    output,
    connection,
    status,
    connection.onDidChange(showStatus),
    vscode.commands.registerCommand("atomic.openAtomic", () => openAtomic()),
    vscode.commands.registerCommand("atomic.refresh", () => {
      if (connection.state.kind === "not-connected") connection.connect();
      return tree.refresh();
    }),
  );
  const tree = new TeamTree(connection);
  const view = vscode.window.createTreeView("atomic.team", { treeDataProvider: tree, showCollapseAll: true });
  context.subscriptions.push(tree, view, ...tree.attach(view), { dispose: disposeAllChats });

  const history = new EditorChats(context.globalState);
  context.subscriptions.push(history);
  const commands = new Commands(context.extensionUri, connection, tree, history);
  const openNode = (node: TeamNode | undefined) => {
    if (node?.kind === "bot") {
      ChatPanel.show(context.extensionUri, connection, history, { botId: node.bot.id, botName: node.bot.name, threadId: node.bot.activeTaskId });
    } else if (node?.kind === "thread") {
      ChatPanel.show(context.extensionUri, connection, history, { botId: node.bot.id, botName: node.bot.name, threadId: node.thread.taskId, title: node.thread.title });
    }
  };
  context.subscriptions.push(
    vscode.commands.registerCommand("atomic.openItem", openNode),
    vscode.commands.registerCommand("atomic.newThread", (node: TeamNode | undefined) => {
      if (node?.kind === "bot") commands.newThread(node.bot);
    }),
    vscode.commands.registerCommand("atomic.askChibi", () => commands.askChibi()),
    vscode.commands.registerCommand("atomic.openChat", () => commands.openChat()),
    vscode.commands.registerCommand("atomic.sendSelection", () => commands.sendSelection()),
    vscode.commands.registerCommand("atomic.sendFile", (uri?: vscode.Uri) => commands.sendFile(uri)),
    vscode.commands.registerCommand("atomic.openThread", (turn: unknown) => {
      if (isTurnMetadata(turn)) ChatPanel.show(context.extensionUri, connection, history, turn, { watch: true });
    }),
    registerParticipant(connection, context.extensionUri, history),
  );
  const sidebar = new AtomicSidebar(context.workspaceState, context.extensionUri, connection, history);
  context.subscriptions.push(
    sidebar,
    vscode.window.registerWebviewViewProvider(SIDEBAR_VIEW_ID, sidebar, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.commands.registerCommand("atomic.sidebar.newThread", () => sidebar.newChat()),
    vscode.commands.registerCommand("atomic.sidebar.history", () => sidebar.showHistory()),
    vscode.commands.registerCommand("atomic.dictate", () => (ChatPanel.focused ?? sidebar.chat)?.toggleDictation()),
  );
  showStatus();
  connection.connect();
}

export function deactivate(): void {}
