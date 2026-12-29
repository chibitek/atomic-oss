import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as vscode from "vscode";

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
import { isPermanentWaitError, WAIT_RETRY_MAX_FAILURES, waitRetryDelayMs } from "../src/wait-retry";

const extensionUri = vscode.Uri.file("/ext");

/** Advances fake time in 1s steps so a leaked interval cannot flood the heap in one jump. */
async function advance(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 1_000) {
    await vi.advanceTimersByTimeAsync(Math.min(1_000, ms - elapsed));
  }
}

function testConnection(waitThread: () => Promise<unknown>) {
  const api = {
    waitThread: vi.fn(waitThread),
    readThread: vi.fn(() => Promise.resolve({ bot: { id: "b1", name: "Bot One", busy: true, tasks: [] }, messages: [], hasMore: false })),
    listBots: vi.fn(() => Promise.resolve([])),
  };
  const connection = {
    state: { kind: "ready" },
    api,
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

const rejecting = (message: string) => () => Promise.reject(new Error(message));

describe("chat wait loop retries [AR-2dbc6f99]", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    disposeAllChats();
    mock.panels.length = 0;
    vi.useRealTimers();
  });

  it("classifies permanent and transient failures", () => {
    for (const message of [
      "Atomic API error (401): unauthorized",
      "Atomic API error (403): forbidden",
      "Atomic refused this editor's token",
      "the Atomic assistant token file must be private (chmod 600)",
      "Unknown tool: wait_thread",
      "Bot not found: b1",
      "Task 't-1' does not belong to bot 'b1'",
      "Atomic API error (404): missing",
    ]) {
      expect(isPermanentWaitError(new Error(message)), message).toBe(true);
    }
    for (const message of [
      "Atomic's MCP server stopped (exit code 1)",
      "Atomic is not connected",
      "Atomic did not answer tools/call in time",
      "fetch failed",
      "Atomic API error (503): busy",
      "Atomic API error (429): slow down",
      "Atomic API error (408): timeout",
    ]) {
      expect(isPermanentWaitError(new Error(message)), message).toBe(false);
    }
  });

  it("backs off exponentially with a cap", () => {
    const delays = Array.from({ length: WAIT_RETRY_MAX_FAILURES }, (_, i) => waitRetryDelayMs(i + 1));
    for (let i = 1; i < delays.length; i++) expect(delays[i]!).toBeGreaterThanOrEqual(delays[i - 1]!);
    expect(delays[1]!).toBeGreaterThan(delays[0]!);
    expect(Math.max(...delays)).toBeLessThanOrEqual(60_000);
  });

  it("stops at once on a permanent error and stops the 1s reload poll", async () => {
    const { api, connection } = testConnection(rejecting("Atomic API error (401): unauthorized"));
    ChatPanel.show(extensionUri, connection, testHistory(), { botId: "b1", botName: "Bot One", threadId: "t-1" }, { watch: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.waitThread).toHaveBeenCalledTimes(1);

    await advance(10 * 60_000);
    expect(api.waitThread, "wait_thread kept retrying after a permanent error").toHaveBeenCalledTimes(1);
    const reads = api.readThread.mock.calls.length;
    await advance(60_000);
    expect(api.readThread.mock.calls.length - reads, "thread kept being re-read every second after a permanent error").toBeLessThanOrEqual(4);
  });

  it("bounds retries on transient errors with backoff", async () => {
    const { api, connection } = testConnection(rejecting("Atomic's MCP server stopped (exit code 1)"));
    ChatPanel.show(extensionUri, connection, testHistory(), { botId: "b1", botName: "Bot One", threadId: "t-1" }, { watch: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.waitThread).toHaveBeenCalledTimes(1);

    // Not a fixed 5s retry: the second try waits longer than the first gap would allow if it were immediate.
    await advance(10 * 60_000);
    const calls = api.waitThread.mock.calls.length;
    expect(calls).toBeGreaterThan(1);
    expect(calls, "transient failures retried without a bound").toBeLessThanOrEqual(WAIT_RETRY_MAX_FAILURES);
    await advance(10 * 60_000);
    expect(api.waitThread.mock.calls.length).toBe(calls);
  });

  it("cancels a pending retry delay when the chat is disposed", async () => {
    const { api, connection } = testConnection(rejecting("Atomic's MCP server stopped (exit code 1)"));
    const panel = ChatPanel.show(extensionUri, connection, testHistory(), { botId: "b1", botName: "Bot One", threadId: "t-1" }, { watch: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(api.waitThread).toHaveBeenCalledTimes(1);
    panel.dispose();
    await advance(10 * 60_000);
    expect(api.waitThread).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount(), "timers left running after dispose").toBe(0);
  });
});
