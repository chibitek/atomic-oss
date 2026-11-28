import * as vscode from "vscode";

import { botStatus, type Bot } from "./atomic";
import { isDefaultBot } from "./bot-match";
import { ChatPanel } from "./chat";
import { errorText, type AtomicConnection } from "./connection";
import type { EditorChats } from "./history-store";
import { buildAskMessage, buildCodeMessage, threadTitle, type CodeSource } from "./message";
import type { TeamTree } from "./tree";
import { workspaceContext } from "./workspace";

const STATUS_TEXT = { working: "working", waiting: "waiting on you", idle: "" } as const;

export function defaultBotName(): string {
  return vscode.workspace.getConfiguration("atomic").get<string>("defaultBot")?.trim() || "Chibi";
}

export class Commands {
  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly connection: AtomicConnection,
    private readonly tree: TeamTree,
    private readonly history: EditorChats,
  ) {}

  private async team(): Promise<Bot[] | undefined> {
    const api = await this.connection.requireApi();
    if (!api) return undefined;
    try {
      const bots = await api.listBots();
      if (bots.length) return bots;
      void vscode.window.showInformationMessage("Your Atomic team has no bots yet. Create one in Atomic.");
    } catch (error) {
      void vscode.window.showErrorMessage(errorText(error));
    }
    return undefined;
  }

  async pickBot(placeHolder: string): Promise<Bot | undefined> {
    const bots = await this.team();
    if (!bots) return undefined;
    const wanted = defaultBotName();
    const ordered = [...bots].sort((a, b) => Number(isDefaultBot(b, wanted, bots)) - Number(isDefaultBot(a, wanted, bots)));
    const picked = await vscode.window.showQuickPick(
      ordered.map((bot) => ({
        label: bot.name,
        description: [bot.chiefOfStaff && !bot.section ? "Chief of Staff" : bot.title, STATUS_TEXT[botStatus(bot)]].filter(Boolean).join(" · "),
        detail: bot.description?.split("\n")[0],
        bot,
      })),
      { placeHolder, matchOnDescription: true, matchOnDetail: true },
    );
    return picked?.bot;
  }

  private async startAndOpen(bot: { id: string; name: string }, message: string, title: string): Promise<void> {
    const api = await this.connection.requireApi();
    if (!api) return;
    try {
      const started = await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: `Sending to ${bot.name}…` },
        () => api.startThread(bot.id, message, title),
      );
      await this.history.remember({ botId: started.botId, threadId: started.threadId, title });
      ChatPanel.show(this.extensionUri, this.connection, this.history, { botId: started.botId, botName: started.botName, threadId: started.threadId, title }, { watch: true });
      void this.tree.refresh();
    } catch (error) {
      void vscode.window.showErrorMessage(`Atomic: ${errorText(error)}`);
    }
  }

  async askChibi(): Promise<void> {
    const question = await vscode.window.showInputBox({ title: `Ask ${defaultBotName()}`, prompt: "What should your Atomic team do?", ignoreFocusOut: true });
    if (!question?.trim()) return;
    const bots = await this.team();
    if (!bots) return;
    const wanted = defaultBotName();
    const bot = bots.find((candidate) => isDefaultBot(candidate, wanted, bots)) ?? { id: wanted, name: wanted };
    const context = workspaceContext(vscode.window.activeTextEditor?.document.uri);
    await this.startAndOpen(bot, buildAskMessage(question, context), threadTitle(question));
  }

  async openChat(): Promise<void> {
    const bot = await this.pickBot("Open a chat with…");
    if (!bot) return;
    ChatPanel.show(this.extensionUri, this.connection, this.history, { botId: bot.id, botName: bot.name, threadId: bot.activeTaskId });
  }

  newThread(bot: Bot): void {
    ChatPanel.show(this.extensionUri, this.connection, this.history, { botId: bot.id, botName: bot.name });
  }

  async sendSelection(): Promise<void> {
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showInformationMessage("Open a file and select some code to send.");
      return;
    }
    const selection = editor.selection;
    if (selection.isEmpty) return this.sendFile(editor.document.uri);
    const endLine = selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line - 1 : selection.end.line;
    const range = new vscode.Range(selection.start.line, 0, endLine, editor.document.lineAt(endLine).range.end.character);
    await this.sendCode(editor.document, {
      path: vscode.workspace.asRelativePath(editor.document.uri, false),
      languageId: editor.document.languageId,
      code: editor.document.getText(range),
      startLine: selection.start.line + 1,
      endLine: endLine + 1,
    });
  }

  async sendFile(uri?: vscode.Uri): Promise<void> {
    const target = uri instanceof vscode.Uri ? uri : vscode.window.activeTextEditor?.document.uri;
    if (!target) {
      void vscode.window.showInformationMessage("Open a file to send it to a bot.");
      return;
    }
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(target);
    } catch (error) {
      void vscode.window.showErrorMessage(`Atomic: cannot read ${target.fsPath}: ${(error as Error).message}`);
      return;
    }
    await this.sendCode(document, {
      path: vscode.workspace.asRelativePath(document.uri, false),
      languageId: document.languageId,
      code: document.getText(),
    });
  }

  private async sendCode(document: vscode.TextDocument, source: CodeSource): Promise<void> {
    const bot = await this.pickBot(`Send ${source.path} to…`);
    if (!bot) return;
    const instruction = await vscode.window.showInputBox({
      title: `Send to ${bot.name}`,
      prompt: "What should the bot do with it? (optional)",
      placeHolder: "Please review this code.",
      ignoreFocusOut: true,
    });
    if (instruction === undefined) return;
    const message = buildCodeMessage(source, instruction, workspaceContext(document.uri));
    const range = source.startLine ? `:${source.startLine}-${source.endLine}` : "";
    await this.startAndOpen(bot, message, threadTitle(instruction.trim() || `Review ${source.path}${range}`));
  }
}
