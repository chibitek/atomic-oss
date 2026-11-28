import { afterEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";

interface MockPanel {
  title: string;
  visible: boolean;
  reveal: () => void;
  post: (message: unknown) => void;
}

const mock = vi.hoisted(() => ({ panels: [] as { title: string; visible: boolean; reveal: () => void; post: (message: unknown) => void }[] }));

vi.mock("vscode", () => {
  class EventEmitter<T> {
    private listeners = new Set<(value: T) => void>();
    event = (listener: (value: T) => void) => {
      this.listeners.add(listener);
      return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value: T): void {
      for (const listener of this.listeners) listener(value);
    }
    dispose(): void {
      this.listeners.clear();
    }
  }
  const uri = (path: string) => ({ path, fsPath: path, scheme: "file", toString: () => path });
  const createWebviewPanel = (_viewType: string, title: string) => {
    const didDispose = new EventEmitter<void>();
    const didChangeViewState = new EventEmitter<unknown>();
    let onMessage: ((message: unknown) => void) | undefined;
    const panel = {
      title,
      visible: false,
      iconPath: undefined as unknown,
      webview: {
        html: "",
        cspSource: "test-csp",
        asWebviewUri: (value: unknown) => value,
        onDidReceiveMessage: (listener: (message: unknown) => void) => {
          onMessage = listener;
          return { dispose: () => undefined };
        },
        postMessage: () => Promise.resolve(true),
      },
      reveal: vi.fn(),
      onDidDispose: didDispose.event,
      onDidChangeViewState: didChangeViewState.event,
      dispose: () => didDispose.fire(),
      post: (message: unknown) => onMessage?.(message),
    };
    mock.panels.push(panel);
    return panel;
  };
  return {
    EventEmitter,
    ViewColumn: { Beside: -2 },
    Uri: { file: uri, joinPath: (base: { path: string }, ...segments: string[]) => uri([base.path, ...segments].join("/")) },
    env: { language: "en" },
    l10n: { t: (message: string) => message },
    window: { createWebviewPanel, activeTextEditor: undefined, visibleTextEditors: [] },
    workspace: {
      getConfiguration: () => ({ get: () => undefined }),
      getWorkspaceFolder: () => undefined,
      workspaceFolders: undefined,
      workspaceFile: undefined,
    },
    extensions: { getExtension: () => undefined },
    commands: { executeCommand: () => Promise.resolve(undefined) },
  };
});

import { ChatPanel, disposeAllChats } from "../src/chat";
import type { AtomicConnection } from "../src/connection";
import { EditorChats } from "../src/history-store";

const extensionUri = vscode.Uri.file("/ext");

function testConnection() {
  const api = {
    startThread: vi.fn(() => Promise.resolve({ botId: "b1", botName: "Bot One", threadId: "t-1" })),
  };
  // `api` stays undefined so polling and watch loops end immediately; sends go through requireApi.
  const connection = {
    state: { kind: "ready" },
    api: undefined,
    requireApi: () => Promise.resolve(api),
    onDidChange: () => ({ dispose: () => undefined }),
  } as unknown as AtomicConnection;
  return { api, connection };
}

function testHistory(): EditorChats {
  const memento = {
    keys: () => [],
    get: <T,>(_key: string, fallback?: T) => fallback,
    update: () => Promise.resolve(),
  } as unknown as vscode.Memento;
  return new EditorChats(memento);
}

describe("ChatPanel registration", () => {
  afterEach(() => {
    disposeAllChats();
    mock.panels.length = 0;
  });

  it("opens a fresh panel for New thread after the first send binds the old one to a thread", async () => {
    const { api, connection } = testConnection();
    const history = testHistory();
    const target = { botId: "b1", botName: "Bot One" };
    const first = ChatPanel.show(extensionUri, connection, history, target);
    expect(mock.panels).toHaveLength(1);

    const started = new Promise((resolve) => first.onDidStartThread(resolve));
    (mock.panels[0] as MockPanel).post({ type: "send", text: "hello" });
    await started;
    expect(api.startThread).toHaveBeenCalledOnce();

    const second = ChatPanel.show(extensionUri, connection, history, { botId: "b1", botName: "Bot One" });
    expect(second, "New thread revealed the thread-bound panel instead of opening a new one").not.toBe(first);
    expect(mock.panels).toHaveLength(2);

    const revealed = ChatPanel.show(extensionUri, connection, history, { botId: "b1", botName: "Bot One", threadId: "t-1" });
    expect(revealed).toBe(first);
  });
});
