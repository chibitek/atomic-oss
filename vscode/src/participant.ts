import * as vscode from "vscode";

import type { AtomicApi, OutgoingImage } from "./atomic";
import { imageMime, imageRefusal } from "./images";
import { CONNECT_HINT, errorText, type AtomicConnection } from "./connection";
import { defaultBotName } from "./commands";
import type { EditorChats } from "./history-store";
import { buildChatMessage, threadTitle, type CodeSource } from "./message";
import { lastThread, resolveTarget, type TurnMetadata } from "./participant-model";
import { workspaceContext } from "./workspace";

export const PARTICIPANT_ID = "atomic.chat";
const MAX_WAIT_MS = 30 * 60_000;

async function referencedCode(references: readonly vscode.ChatPromptReference[]): Promise<CodeSource[]> {
  const sources: CodeSource[] = [];
  for (const reference of references) {
    const value = reference.value;
    const uri = value instanceof vscode.Uri ? value : value instanceof vscode.Location ? value.uri : undefined;
    if (!uri || imageMime(uri.path)) continue;
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(uri);
    } catch {
      continue;
    }
    const range = value instanceof vscode.Location && !value.range.isEmpty ? value.range : undefined;
    sources.push({
      path: vscode.workspace.asRelativePath(uri, false),
      languageId: document.languageId,
      code: document.getText(range),
      ...(range ? { startLine: range.start.line + 1, endLine: range.end.line + 1 } : {}),
    });
  }
  return sources;
}

/** Images attached in the Chat view: pasted ones (ChatReferenceBinaryData, newer VS Code) and image files. */
async function referencedImages(references: readonly vscode.ChatPromptReference[]): Promise<OutgoingImage[]> {
  const images: OutgoingImage[] = [];
  for (const reference of references) {
    const value = reference.value as unknown;
    let image: { name: string; mime: string; bytes: Uint8Array } | undefined;
    if (value instanceof vscode.Uri) {
      const mime = imageMime(value.path);
      if (!mime) continue;
      const bytes = await vscode.workspace.fs.readFile(value).then((data) => data, () => undefined);
      if (bytes) image = { name: value.path.split("/").pop() || "image", mime, bytes };
    } else if (value && typeof value === "object" && typeof (value as { mimeType?: unknown }).mimeType === "string" && typeof (value as { data?: unknown }).data === "function") {
      const binary = value as { mimeType: string; data(): Thenable<Uint8Array> };
      const mime = imageMime(binary.mimeType);
      if (!mime) continue;
      const bytes = await Promise.resolve(binary.data()).then((data) => data, () => undefined);
      if (bytes) image = { name: reference.id.split(/[\\/]/).pop() || "Pasted image", mime, bytes };
    }
    if (!image || imageRefusal({ name: image.name, mime: image.mime, size: image.bytes.byteLength }, images.length)) continue;
    images.push({ name: image.name, mime: image.mime, base64: Buffer.from(image.bytes).toString("base64") });
  }
  return images;
}

async function waitForReply(
  api: AtomicApi,
  turn: TurnMetadata,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<void> {
  // Stop in the Chat view stops the bot too.
  const cancel = token.onCancellationRequested(() => void api.stopThread(turn.botId, turn.threadId).catch(() => undefined));
  try {
    await followReply(api, turn, stream, token);
  } finally {
    cancel.dispose();
  }
}

async function followReply(
  api: AtomicApi,
  turn: TurnMetadata,
  stream: vscode.ChatResponseStream,
  token: vscode.CancellationToken,
): Promise<void> {
  const deadline = Date.now() + MAX_WAIT_MS;
  let askedPerson = false;
  while (!token.isCancellationRequested && Date.now() < deadline) {
    const result = await api.waitThread(turn.botId, turn.threadId, 20);
    if (result.status === "timed-out") continue;
    if (result.status === "needs-person") {
      if (!askedPerson) {
        askedPerson = true;
        stream.markdown(`${turn.botName} needs your answer in Atomic before it can continue.\n\n`);
        stream.button({ command: "atomic.openAtomic", title: "Open Atomic" });
      }
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      continue;
    }
    if (result.status === "settled") {
      stream.markdown(result.reply?.trim() || `${turn.botName} finished without a written reply.`);
      return;
    }
    if (result.status === "interrupted") {
      stream.markdown(`${result.reply?.trim() ? `${result.reply.trim()}\n\n` : ""}_Interrupted._`);
      return;
    }
    stream.markdown(`${turn.botName} stopped: ${result.note ?? result.status}.`);
    return;
  }
  if (!token.isCancellationRequested) stream.markdown(`${turn.botName} is still working. Follow along in the Atomic sidebar.`);
  stream.button({ command: "atomic.openThread", title: "Open in Atomic chat", arguments: [turn] });
}

export function registerParticipant(connection: AtomicConnection, extensionUri: vscode.Uri, chats: EditorChats): vscode.Disposable {
  if (typeof vscode.chat?.createChatParticipant !== "function") return { dispose() {} };
  const handler: vscode.ChatRequestHandler = async (request, context, stream, token) => {
    const api = connection.api;
    if (!api) {
      stream.markdown(`${CONNECT_HINT}.`);
      stream.button({ command: "atomic.openAtomic", title: "Open Atomic" });
      return {};
    }
    try {
      const bots = await api.listBots();
      const history = context.history.map((turn) =>
        turn instanceof vscode.ChatResponseTurn ? { participant: turn.participant, metadata: turn.result.metadata } : { participant: turn.participant });
      const target = resolveTarget(request.command, request.prompt, bots, defaultBotName(), lastThread(history, PARTICIPANT_ID));
      if (target.kind === "no-bots") {
        stream.markdown("Your Atomic team has no bots yet. Create one in Atomic.");
        return {};
      }
      if (target.kind === "unknown-bot") {
        stream.markdown(`No bot named "${target.name}". Your team: ${target.names.join(", ")}.\n\nTry \`@atomic /bot ${target.names[0]} your message\`.`);
        return {};
      }
      const sources = await referencedCode(request.references);
      const images = await referencedImages(request.references);
      const message = buildChatMessage(target.prompt, sources, workspaceContext(vscode.window.activeTextEditor?.document.uri));
      let turn: TurnMetadata;
      const previous = lastThread(history, PARTICIPANT_ID);
      if (!target.fresh && previous && previous.botId === target.bot.id) {
        await api.sendToThread(previous.botId, previous.threadId, message, images);
        turn = previous;
      } else {
        const title = threadTitle(target.prompt || "Code from VS Code");
        const started = await api.startThread(target.bot.id, message, title, images);
        turn = { botId: started.botId, botName: started.botName, threadId: started.threadId };
        void chats.remember({ botId: started.botId, threadId: started.threadId, title });
      }
      stream.progress(`${turn.botName} is working…`);
      await waitForReply(api, turn, stream, token);
      return { metadata: turn };
    } catch (error) {
      stream.markdown(`Atomic: ${errorText(error)}`);
      return {};
    }
  };
  const participant = vscode.chat.createChatParticipant(PARTICIPANT_ID, handler);
  participant.iconPath = vscode.Uri.joinPath(extensionUri, "media", "icon.png");
  return participant;
}
