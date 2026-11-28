// The welcome's VS Code side: localized strings, the dismissed "What's new"
// version in globalState, and the release notes bundled from the app.

import * as vscode from "vscode";

import { RELEASE_NOTES } from "../../src/lib/release-notes";
import { buildWelcome, renderWelcome } from "./welcome";
import { welcomeStrings } from "./welcome-strings";

export const WHATS_NEW_KEY = "atomic.whatsNewDismissed";

let store: vscode.Memento | undefined;

/** Called once on activation with the extension's globalState. */
export function initWelcome(globalState: vscode.Memento): void {
  store = globalState;
}

/** The welcome section for a new webview; each call picks a fresh greeting. */
export function welcomeHtml(): string {
  const strings = welcomeStrings((message, ...args) => vscode.l10n.t(message, ...args));
  return renderWelcome(buildWelcome({
    strings,
    notes: RELEASE_NOTES,
    dismissed: store?.get<string>(WHATS_NEW_KEY),
    platform: process.platform,
  }));
}

/** Hides "What's new" until a release newer than `version`. */
export async function dismissWhatsNew(version: string): Promise<void> {
  await store?.update(WHATS_NEW_KEY, version);
}
